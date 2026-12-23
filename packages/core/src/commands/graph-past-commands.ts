// The time slider as commands (rule 3): the notes and links on a past day, and what changed since
// one. Pompom's own screens see every note, deleted ones too, with history read up to now; every
// other route sees only versions that were public when saved, of notes it may see now, and never
// reads history itself (rule 8). Before history began a day is approximate: notes on their own
// dates, with today's links.
import { z } from "zod";
import { type Facts, scopedFacts } from "../graph/facts.ts";
import { type PastDay, PastGraph } from "../graph/past.ts";
import { findPeriods } from "../graph/period.ts";
import { NOTE_LIMIT } from "../graph/types.ts";
import type { ScopedContext } from "../privacy/scope.ts";
import type { SearchIndex } from "../search/store.ts";
import { macZone } from "../tasks/clock.ts";
import type { Context } from "./context.ts";
import { ownerView, refStamp, SERVER_WAIT_MS } from "./graph-ask-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const READ = { vault: "read", cache: "read" } as const;
/** The records ref too: a commit read before its privacy record is read again once it has one. */
const PAST_REFS = ["refs/notes/pompom-private"];

/** How long `graph history` waits for a read it starts: a few new commits' worth. */
const HISTORY_WAIT_MS = 250;

const readAt = new Map<string, string>();
const reading = new Map<string, Promise<void>>();

/** Notes routes outside Pompom's screens may not see now: private, failed to read, or held. */
function hiddenNotes(index: SearchIndex): Set<string> {
  return new Set(
    (
      index.db
        .prepare(
          "select path from notes where private != 0 union select path from failed union select path from held",
        )
        .all() as { path: string }[]
    ).map((r) => r.path),
  );
}

/** Read history into the past graph, once at a time for each cache; the server in slices. */
function readPast(ctx: Context, stamp: string): Promise<void> {
  const dir = ctx.cacheDir();
  const going = reading.get(dir);
  if (going) return going;
  const history = ctx.history();
  const index = ctx.index();
  // The server lets other work in between chunks; the terminal reads straight through.
  const pause = ctx.options.history
    ? () => new Promise<void>((resolve) => setImmediate(resolve))
    : undefined;
  const known = index.db.prepare("select 1 from notes where path = ?");
  const run = (async () => {
    const past = new PastGraph(dir);
    try {
      for (;;) {
        index.syncHeld();
        const r = await past.sync(history, {
          hidden: () => hiddenNotes(index),
          now: ctx.now,
          known: (p) => known.get(p) !== undefined,
          ...(pause ? { pause } : {}),
        });
        if (r.raced) break;
        if (r.done || r.read === 0) {
          if (r.done) readAt.set(dir, stamp);
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    } catch {
      // History that cannot be read now leaves the past as last read.
    } finally {
      past.close();
      reading.delete(dir);
    }
  })();
  reading.set(dir, run);
  return run;
}

/**
 * Read history's new commits into the past graph, if the branch moved since the last read: the
 * server does this on its regular beat, so outside routes, which answer only from history read up
 * to the branch, wait for it as briefly as they can.
 */
export function refreshPast(ctx: Context): Promise<void> {
  const stamp = refStamp(ctx.vault().root, PAST_REFS);
  return readAt.get(ctx.cacheDir()) === stamp ? Promise.resolve() : readPast(ctx, stamp);
}

/** The past graph with history read up to now: in the terminal to the end, in the server a moment. */
async function ownerPast<T>(ctx: Context, use: (past: PastGraph) => Promise<T>): Promise<T> {
  const stamp = refStamp(ctx.vault().root, PAST_REFS);
  if (readAt.get(ctx.cacheDir()) !== stamp) {
    const read = readPast(ctx, stamp);
    if (ctx.options.history)
      await Promise.race([read, new Promise((r) => setTimeout(r, SERVER_WAIT_MS))]);
    else await read;
  }
  const past = new PastGraph(ctx.cacheDir());
  try {
    return await use(past);
  } finally {
    past.close();
  }
}

/** A day as the route sees it: notes keyed by where they are now (or as deleted), and the links. */
interface View {
  notes: Map<
    string,
    { path: string; title: string; gone: boolean; private: boolean; version: string | null }
  >;
  /** Each link by its notes' keys. */
  links: Map<string, [string, string]>;
}

const linkKey = (a: string, b: string) => JSON.stringify([a, b]);

const goneKey = (nid: number) => `\0gone:${nid}`;

function viewOfDay(day: PastDay): View {
  const keyOf = new Map<number, string>();
  const notes: View["notes"] = new Map();
  for (const n of day.notes) {
    const key = n.now ?? goneKey(n.nid);
    keyOf.set(n.nid, key);
    notes.set(key, {
      path: n.path,
      title: n.title,
      gone: n.now === null,
      private: n.private,
      version: n.version,
    });
  }
  const links: View["links"] = new Map();
  for (const [a, b] of day.links) {
    const x = keyOf.get(a);
    const y = keyOf.get(b);
    if (x !== undefined && y !== undefined) links.set(linkKey(x, y), [x, y]);
  }
  return { notes, links };
}

/** Before history began: the notes made by then, on their own dates, with today's links. */
function viewOfDates(f: Facts, at: number): View {
  const notes: View["notes"] = new Map();
  for (const n of f.notes.values())
    if (n.made <= at)
      notes.set(n.path, {
        path: n.path,
        title: n.title,
        gone: false,
        private: n.private,
        version: null,
      });
  const links: View["links"] = new Map();
  for (const [a, b] of f.edges) if (notes.has(a) && notes.has(b)) links.set(linkKey(a, b), [a, b]);
  return { notes, links };
}

/** The moment a date names: the end of a day, month or year; the start of what "before" names. */
function momentOf(text: string, now: number, from: boolean): number {
  const t = text.trim().toLowerCase();
  if (t === "now" || t === "现在") return now;
  const p = findPeriods(text, { now, timeZone: macZone() })[0];
  if (!p)
    throw new CommandError(
      "usage",
      `"${text}" is not a date Pompom can read, such as 1 March 2025.`,
    );
  const at = from
    ? ((p.kind === "before" ? p.to : p.from) ?? p.to ?? now)
    : p.kind === "since"
      ? (p.from ?? now)
      : (p.to ?? p.from ?? now);
  return Math.min(at, now);
}

const dayFormat = () =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: macZone(),
  });

/** The day a moment falls on, as words: the moment itself is the end of it, so a millisecond before. */
const dayWords = (at: number, end: boolean) => dayFormat().format(new Date(end ? at - 1 : at));

const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

interface Past {
  /** When the vault's history (as the route sees it) began; null when there is none. */
  began: number | null;
  /** The views at these moments, the last being now. */
  views: View[];
  approximate: boolean[];
  reading: boolean;
  /** How far history has been read, for Pompom's own screens; null for any other route. */
  through: number | null;
  scoped: boolean;
}

function ownerViews(ctx: Context, moments: number[]): Promise<Past> {
  return ownerPast(ctx, async (past) => {
    const progress = past.progress();
    const index = ctx.index();
    const hidden = hiddenNotes(index);
    const needDates = moments.some((m) => progress.began === null || m < progress.began);
    const dates = needDates ? await ownerView(ctx, (f) => f) : null;
    // One view for each different moment: "now" asked against now is worked out once.
    const made = new Map<number, View>();
    const views = moments.map((m) => {
      let v = made.get(m);
      if (!v) {
        v =
          progress.began === null || m < progress.began
            ? viewOfDates(dates as Facts, m)
            : viewOfDay(past.day(past.seqAt(m), (p) => hidden.has(p)));
        made.set(m, v);
      }
      return v;
    });
    return {
      began: progress.began,
      views,
      approximate: moments.map((m) => progress.began === null || m < progress.began),
      reading: !progress.done,
      through: progress.through,
      scoped: false,
    };
  });
}

function scopedViews(ctx: ScopedContext, moments: number[]): Past {
  const now = ctx.now ?? Date.now();
  const { began, days } = ctx.scope.past(moments);
  const dates = days.some((d) => d === null) ? scopedFacts(ctx.scope, now) : null;
  return {
    began,
    views: days.map((d, i) =>
      d ? viewOfDay(d) : viewOfDates(dates as Facts, moments[i] as number),
    ),
    approximate: days.map((d) => d === null),
    reading: false,
    through: null,
    scoped: true,
  };
}

const pastNote = z.object({
  /** Its path that day. */
  path: z.string(),
  title: z.string(),
  /** Where it is now, or null if it has since been deleted. */
  now: z.string().nullable(),
  /** Private, or not known to be public, then or now; always false for any other route. */
  private: z.boolean(),
  /** The commit that saved the version shown, to open it; null for any other route. */
  version: z.string().nullable(),
});

const notesOf = (v: View, limit: number, among?: Set<string>) =>
  [...v.notes]
    // Asked about some notes (those a screen draws): only those, then the ones deleted since.
    .filter(([key, n]) => !among || among.has(key) || n.gone)
    .sort(
      (a, b) =>
        (among ? Number(a[1].gone) - Number(b[1].gone) : 0) ||
        (a[1].path < b[1].path ? -1 : a[1].path > b[1].path ? 1 : 0),
    )
    .slice(0, limit)
    .map(([key, n]) => ({
      path: n.path,
      title: n.title,
      now: n.gone ? null : key,
      private: n.private,
      version: n.version,
    }));

const listedPaths = (listed: { path: string }[]) => new Set(listed.map((n) => n.path));

const approxNote = (past: Past) =>
  past.began === null
    ? past.scoped
      ? "This is approximate: notes are placed by their own dates."
      : "This is approximate: the vault has no history yet, so notes are placed by their own dates."
    : past.scoped
      ? `Before ${dayWords(past.began, false)} this is approximate.`
      : `Before ${dayWords(past.began, false)} this is approximate: the vault's history starts then.`;

const atIn = z.object({
  date: z
    .string()
    .min(1)
    .describe('The day to show: "1 March 2025", "2025-03", "去年", "last week"'),
  limit: z
    .number()
    .int()
    .min(0)
    .max(NOTE_LIMIT)
    .default(NOTE_LIMIT)
    .describe("How many notes to list"),
  among: z
    .array(z.string())
    .max(NOTE_LIMIT)
    .optional()
    .describe("Only these notes, by their paths now (and those deleted since)"),
});

const atOut = z.object({
  /** The moment shown, in ms: the end of the day named. */
  at: z.number(),
  /** Worked out from the notes' own dates, before the vault's history began. */
  approximate: z.boolean(),
  /** When history began, as this route sees it. */
  began: z.number().nullable(),
  /** History is still being read: later days may be missing what is not read yet. */
  reading: z.boolean(),
  /** When the last commit read was made ("Reading the vault's history: March 2025"); null for any other route. */
  through: z.number().nullable(),
  total: z.number(),
  totalLinks: z.number(),
  /** Notes there now that were not there then. */
  since: z.number(),
  notes: z.array(pastNote),
  /** Links between listed notes, by path that day. */
  links: z.array(z.tuple([z.string(), z.string()])),
  sentence: z.string(),
});

function atView(
  past: Past,
  at: number,
  limit: number,
  now: number,
  among?: string[],
): z.infer<typeof atOut> {
  const [then, today] = past.views as [View, View];
  const since = [...today.notes.keys()].filter((k) => !then.notes.has(k)).length;
  const listed = notesOf(then, limit, among ? new Set(among) : undefined);
  // Links between the notes listed, by their paths that day.
  const paths = listedPaths(listed);
  const listedKeys = new Set([...then.notes].filter(([, n]) => paths.has(n.path)).map(([k]) => k));
  const links = [...then.links.values()]
    .filter(([a, b]) => listedKeys.has(a) && listedKeys.has(b))
    .map(([a, b]) => [then.notes.get(a)?.path, then.notes.get(b)?.path] as [string, string])
    .slice(0, limit * 4);
  const day = at >= now ? "Now" : dayWords(at, true);
  const parts = [
    `${day}: ${count(then.notes.size, "note")}, ${count(then.links.size, "link")}.`,
    since === 0 ? "" : `${count(since, "note has", "notes have")} come since.`,
    past.approximate[0] ? approxNote(past) : "",
    past.reading ? "History is still being read." : "",
  ];
  return {
    at,
    approximate: past.approximate[0] as boolean,
    began: past.began,
    reading: past.reading,
    through: past.through,
    total: then.notes.size,
    totalLinks: then.links.size,
    since,
    notes: listed,
    links,
    sentence: parts.filter(Boolean).join(" "),
  };
}

export const graphAt = defineCommand({
  name: "graph at",
  summary: "The notes and links in the vault on a past day, from its history (the time slider)",
  input: atIn,
  output: atOut,
  positional: ["date"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  async run(ctx, { date, limit, among }) {
    const now = ctx.now;
    const at = momentOf(date, now, false);
    return atView(await ownerViews(ctx, [at, now]), at, limit, now, among);
  },
  scoped(ctx, { date, limit, among }) {
    const now = ctx.now ?? Date.now();
    const at = momentOf(date, now, false);
    return atView(scopedViews(ctx, [at, now]), at, limit, now, among);
  },
  format: (o) =>
    [
      o.sentence,
      ...o.notes
        .slice(0, 20)
        .map((n) => `  ${n.title}${n.now === null ? "  (deleted since)" : ""}`),
      ...(o.total > 20 ? [`  and ${o.total - 20} more`] : []),
    ].join("\n"),
});

const changesIn = z.object({
  since: z.string().min(1).describe('From when: "1 March 2025", "last month", "今年"'),
  limit: z
    .number()
    .int()
    .min(0)
    .max(NOTE_LIMIT)
    .default(NOTE_LIMIT)
    .describe("How many of each to list"),
});

const changedNote = z.object({ path: z.string(), title: z.string(), private: z.boolean() });

const changesOut = z.object({
  since: z.number(),
  approximate: z.boolean(),
  began: z.number().nullable(),
  reading: z.boolean(),
  through: z.number().nullable(),
  /** Notes there now that were not then, by their path now. */
  added: z.array(changedNote),
  /** Notes there then that are gone now, by their path then. */
  removed: z.array(changedNote),
  /** Notes there both times under another path. */
  renamed: z.array(z.object({ from: z.string(), to: z.string(), title: z.string() })),
  /** Links between notes, by path now (or then, for a note since deleted). */
  linksAdded: z.array(z.tuple([z.string(), z.string()])),
  linksRemoved: z.array(z.tuple([z.string(), z.string()])),
  counts: z.object({
    added: z.number(),
    removed: z.number(),
    renamed: z.number(),
    linksAdded: z.number(),
    linksRemoved: z.number(),
  }),
  sentence: z.string(),
});

function changesView(past: Past, since: number, limit: number): z.infer<typeof changesOut> {
  const [then, today] = past.views as [View, View];
  const byPath = (a: { path: string }, b: { path: string }) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  const note = (n: { path: string; title: string; private: boolean }) => ({
    path: n.path,
    title: n.title,
    private: n.private,
  });
  const added = [...today.notes].filter(([k]) => !then.notes.has(k)).map(([, n]) => note(n));
  const removed = [...then.notes].filter(([k]) => !today.notes.has(k)).map(([, n]) => note(n));
  const renamed = [...then.notes].flatMap(([k, was]) => {
    const is = today.notes.get(k);
    return is && is.path !== was.path ? [{ from: was.path, to: is.path, title: is.title }] : [];
  });
  // A link is named by its notes' paths now, or then for a note since deleted.
  const pathOf = (key: string) => today.notes.get(key)?.path ?? then.notes.get(key)?.path ?? key;
  const pair = ([a, b]: [string, string]) => [pathOf(a), pathOf(b)] as [string, string];
  const linksAdded = [...today.links].filter(([k]) => !then.links.has(k)).map(([, l]) => pair(l));
  const linksRemoved = [...then.links].filter(([k]) => !today.links.has(k)).map(([, l]) => pair(l));
  const counts = {
    added: added.length,
    removed: removed.length,
    renamed: renamed.length,
    linksAdded: linksAdded.length,
    linksRemoved: linksRemoved.length,
  };
  const said = [
    counts.added ? `${count(counts.added, "note")} added` : "",
    counts.removed ? `${count(counts.removed, "note")} removed` : "",
    counts.renamed ? `${count(counts.renamed, "note")} renamed` : "",
    counts.linksAdded ? `${count(counts.linksAdded, "link")} added` : "",
    counts.linksRemoved ? `${count(counts.linksRemoved, "link")} removed` : "",
  ].filter(Boolean);
  const list =
    said.length === 0
      ? "nothing has changed"
      : said.length === 1
        ? said[0]
        : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`;
  const parts = [
    `Since ${dayWords(since, false)}: ${list}.`,
    past.approximate[0] ? approxNote(past) : "",
    past.reading ? "History is still being read." : "",
  ];
  const byPair = (a: [string, string], b: [string, string]) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
  return {
    since,
    approximate: past.approximate[0] as boolean,
    began: past.began,
    reading: past.reading,
    through: past.through,
    added: added.sort(byPath).slice(0, limit),
    removed: removed.sort(byPath).slice(0, limit),
    renamed: renamed.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)).slice(0, limit),
    linksAdded: linksAdded.sort(byPair).slice(0, limit),
    linksRemoved: linksRemoved.sort(byPair).slice(0, limit),
    counts,
    sentence: parts.filter(Boolean).join(" "),
  };
}

export const graphChanges = defineCommand({
  name: "graph changes",
  summary: "What changed in the vault's notes and links since a day: added, removed, renamed",
  input: changesIn,
  output: changesOut,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  async run(ctx, { since, limit }) {
    const now = ctx.now;
    const at = momentOf(since, now, true);
    return changesView(await ownerViews(ctx, [at, now]), at, limit);
  },
  scoped(ctx, { since, limit }) {
    const now = ctx.now ?? Date.now();
    const at = momentOf(since, now, true);
    return changesView(scopedViews(ctx, [at, now]), at, limit);
  },
  format: (o) =>
    [
      o.sentence,
      ...o.added.slice(0, 10).map((n) => `  + ${n.title}`),
      ...o.removed.slice(0, 10).map((n) => `  - ${n.title}`),
      ...o.renamed.slice(0, 10).map((n) => `  ${n.from} → ${n.to}`),
    ].join("\n"),
});

const historyOut = z.object({
  /** When the vault's history begins; null with none. */
  began: z.number().nullable(),
  /** Whether it is still being read, and the last moment read so far. */
  reading: z.boolean(),
  through: z.number().nullable(),
});

/**
 * How far the time slider can go: when history began and whether it is still being read. What the
 * Graph screen asks first, so it never works out a whole day of 100,000 notes only to learn this.
 */
export const graphHistory = defineCommand({
  name: "graph history",
  summary: "When the vault's history begins, and whether it is still being read (the time slider)",
  input: z.object({}),
  output: historyOut,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  async run(ctx) {
    // Never waits long for history to be read: reading starts (in the server, a chunk at a time)
    // and what is known so far is the answer. A moment is given, so that a vault saved every few
    // seconds, asked just after a save, is not said to be still reading for its one new commit.
    const stamp = refStamp(ctx.vault().root, PAST_REFS);
    let stale = readAt.get(ctx.cacheDir()) !== stamp;
    if (stale && ctx.options.history) {
      await Promise.race([
        readPast(ctx, stamp),
        new Promise((r) => setTimeout(r, HISTORY_WAIT_MS)),
      ]);
      stale = readAt.get(ctx.cacheDir()) !== stamp;
    }
    const past = new PastGraph(ctx.cacheDir());
    try {
      const p = past.progress();
      return { began: p.began, reading: stale || !p.done, through: p.through };
    } finally {
      past.close();
    }
  },
  scoped(ctx) {
    return { began: ctx.scope.past([]).began, reading: false, through: null };
  },
  format: (o) =>
    o.began === null
      ? "The vault has no history yet."
      : `History begins ${dayWords(o.began, true)}${o.reading ? "; it is still being read." : "."}`,
});

export const GRAPH_PAST_COMMANDS = [graphAt, graphChanges, graphHistory];
