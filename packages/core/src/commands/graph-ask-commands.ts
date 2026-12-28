// The Graph's questions as commands (rule 3): the filter box, the ways in, the sentences beside the
// picture, and why two notes are connected. Pompom's own screens answer from every note on the kept
// map; every other route answers from what its scope may see, on a map worked out from those notes
// alone, so no count, topic, time or sentence gives away a private note (rule 8).
import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type Facts, ownerFacts, scopedFacts } from "../graph/facts.ts";
import { readFilter } from "../graph/filter.ts";
import { aboutNote, type Sentence, summary } from "../graph/summary.ts";
import { Timeline } from "../graph/timeline.ts";
import { NOTE_LIMIT } from "../graph/types.ts";
import { WAY_IDS, way } from "../graph/ways.ts";
import { linksBetween } from "../graph/why.ts";
import { shownWords } from "../tasks/shown-words.ts";
import type { Context } from "./context.ts";
import { findNote } from "./links-command.ts";
import { CommandError, defineCommand } from "./registry.ts";

const READ = { vault: "read", cache: "read" } as const;

/** The branch's ref as the file system has it: when it is as it was, history has no new commit. */
export function refStamp(root: string, more: string[] = []): string {
  return ["refs/heads/main", "packed-refs", "HEAD", ...more]
    .map((f) => {
      try {
        const st = statSync(join(root, ".git", f));
        return `${st.ino}:${st.size}:${st.mtimeMs}`;
      } catch {
        return "-";
      }
    })
    .join("|");
}

/** The ref each cache's history was last read at, so typing in the box does not run git on every key. */
const readAt = new Map<string, string>();
/** A reading of history under way, one per cache. */
const reading = new Map<string, Promise<void>>();
/** How long the server's answer waits for history before answering from what is kept. */
export const SERVER_WAIT_MS = 50;

/** Read history's new commits into the cache's times, once at a time for each cache. */
function readHistory(ctx: Context, stamp: string): Promise<void> {
  const dir = ctx.cacheDir();
  const going = reading.get(dir);
  if (going) return going;
  const history = ctx.history();
  const run = (async () => {
    const timeline = new Timeline(dir);
    try {
      if (!(await timeline.sync(history)).raced) readAt.set(dir, stamp);
    } catch {
      // History that cannot be read now leaves the times as last read.
    } finally {
      timeline.close();
      reading.delete(dir);
    }
  })();
  reading.set(dir, run);
  return run;
}

/**
 * Every note, on the kept map, with history read up to now. The server's history lives as long as
 * the server, so there history is read in the background and the answer waits only a moment for
 * it; the terminal reads it to the end first.
 */
export async function ownerView<T>(ctx: Context, use: (f: Facts) => T): Promise<T> {
  const stamp = refStamp(ctx.vault().root);
  const peek = new Timeline(ctx.cacheDir());
  // Read again when the branch moved, or when this cache has not read a history there is.
  const unread = peek.tip === null && stamp !== "-|-|-";
  peek.close();
  if (readAt.get(ctx.cacheDir()) !== stamp || unread) {
    const read = readHistory(ctx, stamp);
    if (ctx.options.history)
      await Promise.race([read, new Promise((r) => setTimeout(r, SERVER_WAIT_MS))]);
    else await read;
  }
  const timeline = new Timeline(ctx.cacheDir());
  try {
    return use(ownerFacts({ index: ctx.index(), vault: ctx.vault(), timeline, now: ctx.now }));
  } finally {
    timeline.close();
  }
}

const noteOut = z.object({
  path: z.string(),
  title: z.string(),
  folder: z.string(),
  /** Its top-level topic on the map the route sees. */
  topic: z.number().nullable(),
  backlinks: z.number(),
  /** When it was made and last edited, in ms. */
  made: z.number(),
  edited: z.number(),
  /** Drawn with the private ring on Pompom's own screens; always false for any other route. */
  private: z.boolean(),
});

function notesOut(f: Facts, paths: string[], limit: number) {
  return paths.slice(0, limit).flatMap((p) => {
    const n = f.notes.get(p);
    return n
      ? [
          {
            path: n.path,
            title: n.title,
            folder: n.folder,
            topic: n.top,
            backlinks: n.backlinks,
            made: n.made,
            edited: n.edited,
            private: n.private,
          },
        ]
      : [];
  });
}

/** How many of the lit notes sit in each topic, for drawing topics lit on the overview. */
function byTopic(f: Facts, paths: string[]) {
  const counts = new Map<number, number>();
  for (const p of paths) {
    const t = f.notes.get(p)?.top;
    if (t !== null && t !== undefined) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => a[0] - b[0]).map(([topic, notes]) => ({ topic, notes }));
}

const filterIn = z.object({
  text: z
    .string()
    .max(500)
    .describe('What is in the box: "#robotics since March", "Projects", "本周"'),
  asWords: z
    .array(z.string())
    .default([])
    .describe("The text of chips to take as words instead (search these words instead)"),
  limit: z
    .number()
    .int()
    .min(0)
    .max(NOTE_LIMIT)
    .default(NOTE_LIMIT)
    .describe("How many notes to list"),
});

const filterOut = z.object({
  chips: z.array(
    z.object({
      kind: z.enum(["tag", "folder", "date", "private", "way"]),
      text: z.string(),
      label: z.string(),
    }),
  ),
  /** The words left over, searched as Search does. */
  words: z.string(),
  sentence: z.string(),
  /** Every note lit, of which `notes` lists the most linked. */
  total: z.number(),
  notes: z.array(noteOut),
  topics: z.array(z.object({ topic: z.number(), notes: z.number() })),
});

function filterView(f: Facts, input: z.infer<typeof filterIn>): z.infer<typeof filterOut> {
  const r = readFilter(f, input.text, input.asWords);
  const paths = r.lit.map((n) => n.path);
  return {
    chips: r.chips,
    words: r.words,
    sentence: r.sentence,
    total: paths.length,
    notes: notesOut(f, paths, input.limit),
    topics: byTopic(f, paths),
  };
}

export const graphFilter = defineCommand({
  name: "graph filter",
  summary: "What the Graph's filter box recognises in some words, and the notes they light",
  input: filterIn,
  output: filterOut,
  positional: ["text"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  run(ctx, input) {
    return ownerView(ctx, (f) => filterView(f, input));
  },
  scoped({ scope, now }, input) {
    return filterView(scopedFacts(scope, now ?? Date.now()), input);
  },
  format: (o) =>
    [
      ...o.chips.map((c) => `  [${c.label}]`),
      o.sentence,
      ...o.notes.slice(0, 20).map((n) => `  ${n.title}${n.folder ? `  ${n.folder}` : ""}`),
      ...(o.total > 20 ? [`  and ${o.total - 20} more`] : []),
    ].join("\n"),
});

const wayOut = z.object({
  id: z.enum(WAY_IDS),
  name: z.string(),
  sentence: z.string(),
  total: z.number(),
  notes: z.array(noteOut),
  topics: z.array(z.object({ topic: z.number(), notes: z.number() })),
  /** Not edited lately: the folders and topics with no edit for six months, quietest first. */
  groups: z
    .array(
      z.object({
        kind: z.enum(["folder", "topic"]),
        id: z.union([z.string(), z.number()]),
        name: z.string(),
        notes: z.number(),
        last: z.number(),
      }),
    )
    .optional(),
  /** Where topics meet: pairs of topics of ten notes or more that no link joins. */
  apart: z
    .array(
      z.object({
        a: z.object({ id: z.number(), name: z.string(), notes: z.number() }),
        b: z.object({ id: z.number(), name: z.string(), notes: z.number() }),
      }),
    )
    .optional(),
});

const waysIn = z.object({
  way: z
    .enum(WAY_IDS)
    .optional()
    .describe("One thing to show on the graph, with all its notes (up to 3,000)"),
  limit: z
    .number()
    .int()
    .min(0)
    .max(NOTE_LIMIT)
    .optional()
    .describe("How many notes to list for each"),
});

function waysView(f: Facts, input: z.infer<typeof waysIn>) {
  const ids = input.way ? [input.way] : WAY_IDS;
  const limit = input.limit ?? (input.way ? NOTE_LIMIT : 20);
  return {
    ways: ids.map((id) => {
      const w = way(f, id);
      return {
        id: w.id,
        name: w.name,
        sentence: w.sentence,
        total: w.notes.length,
        notes: notesOut(f, w.notes, limit),
        topics: byTopic(f, w.notes),
        ...(w.groups ? { groups: w.groups } : {}),
        ...(w.apart ? { apart: w.apart.slice(0, 50) } : {}),
      };
    }),
  };
}

export const graphWays = defineCommand({
  name: "graph ways",
  summary:
    "What the Graph can show on the graph: notes with no links, not edited lately, most connected, notes linking two topics, grown lately",
  input: waysIn,
  output: z.object({ ways: z.array(wayOut) }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  run(ctx, input) {
    return ownerView(ctx, (f) => waysView(f, input));
  },
  scoped({ scope, now }, input) {
    return waysView(scopedFacts(scope, now ?? Date.now()), input);
  },
  format: (o) =>
    o.ways
      .map((w) =>
        [
          `${w.name}`,
          `  ${w.sentence}`,
          ...w.notes.slice(0, 10).map((n) => `    ${n.title}`),
          ...(w.total > 10 ? [`    and ${w.total - 10} more`] : []),
        ].join("\n"),
      )
      .join("\n\n"),
});

const sentenceOut = z.object({
  text: z.string(),
  /** What a click on it lights. */
  notes: z.array(z.string()),
  topics: z.array(z.number()),
});

function summaryView(f: Facts, path: string | undefined) {
  const cap = (s: Sentence) => ({ ...s, notes: s.notes.slice(0, NOTE_LIMIT) });
  const note = path ? aboutNote(f, path) : undefined;
  return {
    sentences: summary(f).map(cap),
    ...(note ? { note: cap(note) } : {}),
  };
}

export const graphSummary = defineCommand({
  name: "graph summary",
  summary: "The few sentences beside the Graph's picture, and one about a selected note",
  input: z.object({
    note: z.string().optional().describe("A selected note's title, alias or path"),
  }),
  output: z.object({ sentences: z.array(sentenceOut), note: sentenceOut.optional() }),
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  run(ctx, { note }) {
    const path = note === undefined ? undefined : findNote(ctx, note).path;
    return ownerView(ctx, (f) => summaryView(f, path));
  },
  scoped({ scope, now }, { note }) {
    const path = note === undefined ? undefined : scope.findNote(note).path;
    return summaryView(scopedFacts(scope, now ?? Date.now()), path);
  },
  format: (o) =>
    [...o.sentences.map((s) => s.text), ...(o.note ? ["", o.note.text] : [])].join("\n"),
});

const passageOut = z.object({
  from: z.string(),
  to: z.string(),
  text: z.string(),
  headings: z.array(z.string()),
  line: z.number(),
  kind: z.enum(["text", "embed", "property"]),
});

const whyOut = z.object({
  a: z.object({ path: z.string(), title: z.string() }),
  b: z.object({ path: z.string(), title: z.string() }),
  links: z.array(passageOut),
  sentence: z.string(),
});

function whySentence(
  a: { title: string },
  b: { title: string },
  links: z.infer<typeof passageOut>[],
  aPath: string,
) {
  const there = links.filter((l) => l.from === aPath).length;
  const back = links.length - there;
  if (links.length === 0) return `${a.title} and ${b.title} do not link to each other.`;
  if (there > 0 && back > 0) return `${a.title} and ${b.title} link to each other.`;
  return there > 0 ? `${a.title} links to ${b.title}.` : `${b.title} links to ${a.title}.`;
}

export const graphWhy = defineCommand({
  name: "graph why",
  summary: "Why two notes are connected: the passage in each that links to the other",
  input: z.object({
    a: z.string().min(1).describe("One note's title, alias or path"),
    b: z.string().min(1).describe("The other note's title, alias or path"),
  }),
  output: whyOut,
  positional: ["a", "b"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  run(ctx, { a, b }) {
    const x = findNote(ctx, a);
    const y = findNote(ctx, b);
    if (x.path === y.path) throw new CommandError("usage", "Give two different notes.");
    const links = linksBetween(ctx.index(), x.path, y.path);
    return {
      a: { path: x.path, title: x.title },
      b: { path: y.path, title: y.title },
      links,
      sentence: whySentence(x, y, links, x.path),
    };
  },
  scoped({ scope }, { a, b }) {
    const x = scope.findNote(a);
    const y = scope.findNote(b);
    if (x.path === y.path) throw new CommandError("usage", "Give two different notes.");
    // By the names asked, so a refusal never says the path one of them led to (Codex, 13 December 2026).
    const links = scope.linksBetween(a, b, x, y);
    return {
      a: { path: x.path, title: x.title },
      b: { path: y.path, title: y.title },
      links,
      sentence: whySentence(x, y, links, x.path),
    };
  },
  format: (o) =>
    [
      o.sentence,
      ...o.links.map(
        (l) =>
          `  ${l.from}${l.headings.length ? ` § ${l.headings.join(" › ")}` : ""}: ${shownWords(l.text).replace(/\s+/g, " ").slice(0, 160)}`,
      ),
    ].join("\n"),
});

export const GRAPH_ASK_COMMANDS = [graphFilter, graphWays, graphSummary, graphWhy];
