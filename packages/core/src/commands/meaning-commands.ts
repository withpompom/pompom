// Search by meaning's commands (docs/search-by-meaning-plan.md, section 9): `search-meaning` gives
// only the notes close in meaning to a search, leaving out those text search already found, so text
// search's own command is unchanged and never waits; `meaning status`, `get`, `stop`, `build` and
// `remove` do what the bar and Settings do. Behind the `search-meaning` piece.
//
// Privacy (rule 8): the results name and quote notes, private ones included, so they are for
// Pompom's own screens and the terminal with its grant only. No `guest` field (never MCP), no
// `scoped` form, not in the agents' guide, and `search()` itself knows nothing of meaning, so Ask
// and the scoped routes never see it. Status, the download and its removal carry no note data.
//
// The cut-off that hides a section when nothing is near enough waits on the user (card 7): the command
// gives every result with its score, and `min` drops those below a score when asked.

import { join } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { dayPassagesForMeaning } from "../filing/meaning.ts";
import { parseNote } from "../markdown/parse.ts";
import { meaningStatusHere, searchHere } from "../meaning/here.ts";
import { lineNow } from "../meaning/pieces.ts";
import { MeaningReader } from "../meaning/reader.ts";
import type { MeaningFound, MeaningStatus } from "../meaning/service.ts";
import { MeaningStore } from "../meaning/store.ts";
import { readGrant, withGrantLock } from "../privacy/grants.ts";
import {
  BGE_M3,
  clearWanted,
  declinedAt,
  getModelFiles,
  isWanted,
  markDeclined,
  markWanted,
  modelDirOf,
  modelStateOf,
  recordMB,
  removeModel,
} from "../related/model.ts";
import { textHash } from "../related/read.ts";
import { shownWords } from "../tasks/shown-words.ts";
import { FetchFailed } from "../update/stage.ts";
import { vaultFor } from "./capture-commands.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { type Command, CommandError, defineCommand } from "./registry.ts";
import { recordedServer } from "./server-file.ts";

export const PIECE = "search-meaning" as const;

const MB = (n: number) => Math.round(n / 1_000_000);
const modelHere = () => modelDirOf(BGE_M3, machineDir());

/**
 * Whether a search is asked by meaning at all (section 3): at least 2 Chinese characters or 3
 * letters otherwise, and no operator, since `"…"`, `-word`, `path:`, `type:` and `#tag` keep their
 * exact meaning.
 */
export function askableByMeaning(query: string): boolean {
  const q = query.trim();
  if (/"|(^|\s)-\S|(^|\s)(path|type):|(^|\s)#[^\s#]/i.test(q)) return false;
  const han = (q.match(/\p{Script=Han}/gu) ?? []).length;
  const letters = (q.match(/\p{L}/gu) ?? []).length - han;
  return han >= 2 || letters >= 3;
}

const meaningResult = z.object({
  path: z.string(),
  title: z.string(),
  /** Private, or not known to be public: for Pompom's screens and the granted terminal only. */
  private: z.boolean(),
  score: z.number(),
  /** The line the matched piece's passage starts on, and the piece's own words. */
  line: z.number(),
  words: z.string(),
  why: z.literal("meaning"),
});
export type MeaningResult = z.infer<typeof meaningResult> & { icon?: string | null };

export const searchMeaningOut = z.object({
  /**
   * ready: the results; skipped: not asked by meaning (too short, or an operator); no model: the
   * file is not here; unread: nothing read yet; other model: read by another model than the one
   * here; stale: a newer search replaced this one; unavailable: the model could not answer now.
   */
  state: z.enum(["ready", "skipped", "no model", "unread", "other model", "stale", "unavailable"]),
  results: z.array(meaningResult),
  /** The whole vault has been read once: false while the first reading goes on. */
  complete: z.boolean(),
  read: z.number(),
  total: z.number(),
});
export type SearchMeaningOut = z.infer<typeof searchMeaningOut>;

/** The found notes the index still has, with their titles and privacy, less those already found. */
function described(
  ctx: Context,
  found: MeaningFound[],
  skip: Set<string>,
  limit: number,
  min: number | undefined,
  /** Only public notes, left out before the limit (Ask's "Close in meaning", part B). */
  publicOnly = false,
): MeaningResult[] {
  const idx = ctx.index();
  const title = idx.db.prepare("select title, icon from notes where path = ?") as {
    get(p: string): { title: string; icon: string | null } | undefined;
  };
  const out: MeaningResult[] = [];
  for (const f of found) {
    if (out.length >= limit) break;
    if (skip.has(f.path) || (min !== undefined && f.score < min)) continue;
    const n = title.get(f.path);
    // A note gone since it was read is left out until the reader catches up.
    if (!n) continue;
    const priv = idx.privacyOf(f.path) !== "public";
    if (publicOnly && priv) continue;
    // A note changed since keeps only the pieces whose words it still has, at their line now
    // (Codex review and recheck).
    let line = f.line;
    if (f.noteHash !== undefined) {
      const now = textNow(ctx, f.path);
      if (now === undefined) continue;
      if (textHash(now) !== f.noteHash) {
        const at = lineNow(parseNote(f.path, now), f.words);
        if (at === undefined) continue;
        line = at;
      }
    }
    out.push({
      path: f.path,
      title: n.title,
      ...(n.icon ? { icon: n.icon } : {}),
      private: priv,
      score: Math.round(f.score * 1000) / 1000,
      line,
      words: f.words,
      why: "meaning",
    });
  }
  return out;
}

let calls = 0;
/** A tab of its own for one terminal call. */
export const terminalTab = () => `terminal-${process.pid}-${++calls}`;

/** A note's text as it is now; undefined if unreadable. */
function textNow(ctx: Context, path: string): string | undefined {
  try {
    return ctx.vault().read(path);
  } catch {
    return undefined;
  }
}

/** The meaning half of a search, for `search-meaning` and `search --meaning`. */
export async function meaningFor(
  ctx: Context,
  o: {
    query: string;
    found: string[];
    limit: number;
    tab: string;
    min?: number;
    close?: boolean;
    /**
     * With close: when fewer than this many clear the cut-off, the next best are taken down to
     * `ASK_FLOOR` (Ask's meaning half, for a question asked in one language of notes in another).
     */
    fill?: number;
    /** Only public notes, left out before the limit. */
    publicOnly?: boolean;
    /** Stops this search too, beside the command's own signal (Ask's wait, part D2). */
    signal?: AbortSignal;
  },
): Promise<SearchMeaningOut> {
  const empty = (state: SearchMeaningOut["state"], s?: MeaningStatus): SearchMeaningOut => ({
    state,
    results: [],
    complete: s?.complete ?? false,
    read: s?.read ?? 0,
    total: s?.total ?? 0,
  });
  if (!askableByMeaning(o.query)) return empty("skipped");
  const min = o.close ? Math.max(closeCutOff(o.query), o.min ?? -1) : o.min;
  const skip = new Set(o.found);
  // The notes text search found are left out before the finder's first pass, so they never fill
  // its shortlist; a few more are asked for, for notes changed since they were read.
  // Public notes only: more again, so private notes ranked first do not leave none.
  const asked = o.limit + (o.publicOnly ? 45 : 5);
  const service = ctx.options.meaning;
  if (service) {
    const s = service.status();
    if (s.model !== "here") return empty("no model", s);
    const signals = [ctx.options.signal, o.signal].filter((x): x is AbortSignal => x !== undefined);
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    const answer = await service.search(o.tab, o.query, {
      limit: asked,
      skip: o.found,
      ...(signal ? { signal } : {}),
    });
    const now = service.status();
    if (answer.state !== "ready") return empty(answer.state, now);
    if (answer.found.length === 0 && now.pieces === 0) return empty("unread", now);
    return {
      state: "ready",
      results: filled(ctx, answer.found, skip, o, min),
      complete: now.complete,
      read: now.read,
      total: now.total,
    };
  }
  // No server: the model is loaded here, and searches what has been read (rule 4).
  if (modelStateOf(BGE_M3, modelHere()).state !== "here") return empty("no model");
  const make = ctx.options.makeMeaningEmbedder;
  if (!make) throw new CommandError("refused", "This Pompom cannot run the model here.");
  const here = await searchHere(ctx.cacheDir(), o.query, make, asked, o.found);
  if (here.state !== "ready") return empty(here.state);
  return {
    state: "ready",
    results: filled(ctx, here.found, skip, o, min),
    complete: here.complete,
    read: 0,
    total: 0,
  };
}

/**
 * How far below the cut-off Ask's meaning half may reach to fill up to its `fill`: a question in
 * English of a Chinese note scores about 0.52 to 0.65 with bge-m3, under the cut-off of 0.5874,
 * while the eighth note of an unrelated question sits near 0.46 to 0.53 (the cross-language
 * diagnosis, 14 November 2026, `docs/ask-signature-plan.md` part D2). The bar keeps its cut-off.
 */
export const ASK_FLOOR = 0.5;

/** What clears `min`, filled up to `o.fill` from the next best down to `ASK_FLOOR` (with close only). */
function filled(
  ctx: Context,
  found: MeaningFound[],
  skip: Set<string>,
  o: { limit: number; close?: boolean; fill?: number; publicOnly?: boolean },
  min: number | undefined,
): MeaningResult[] {
  const close = described(ctx, found, skip, o.limit, min, o.publicOnly);
  const want = Math.min(o.fill ?? 0, o.limit);
  if (!o.close || close.length >= want || min === undefined || min <= ASK_FLOOR) return close;
  const near = described(ctx, found, skip, want, ASK_FLOOR, o.publicOnly);
  const have = new Set(close.map((r) => r.path));
  return [...close, ...near.filter((r) => !have.has(r.path))].slice(0, want);
}

/**
 * The bar's cut-off for a search (card 7, `ModelRecord.closeIn`): by the search's language, a
 * search with Chinese characters looking for English notes and one without looking for Chinese.
 */
export function closeCutOff(query: string): number {
  const c = BGE_M3.closeIn;
  if (!c) return -1;
  return /\p{Script=Han}/u.test(query) ? c.han : c.other;
}

/** What a terminal shows for the meaning half: its results, or why there are none. */
export function formatMeaning(o: SearchMeaningOut): string {
  switch (o.state) {
    case "skipped":
      return "Search by meaning needs at least 3 letters or 2 Chinese characters, and no operators.";
    case "no model":
      return `Search by meaning needs a ${recordMB(BGE_M3)} MB file, once. Get it with: pompom meaning get`;
    case "unread":
      return "No notes have been read for meaning yet. Pompom reads them while it runs; without it running: pompom meaning build";
    case "other model":
      return "Your notes were read by another model. Pompom reads them again while it runs; without it running: pompom meaning build";
    case "stale":
      return "A newer search replaced this one.";
    case "unavailable":
      return "Search by meaning could not answer just now. Try again.";
    default:
      break;
  }
  const lines = o.results.map(
    (r) =>
      `${r.title}${r.private ? "  (private)" : ""}  (line ${r.line}, meaning ${r.score.toFixed(2)})\n  ${shownWords(r.words).replace(/\s+/g, " ")}`,
  );
  if (lines.length === 0) lines.push("No notes close in meaning.");
  if (!o.complete && o.total > 0) lines.push(`Reading your notes: ${o.read} of ${o.total}.`);
  return lines.join("\n");
}

export const searchMeaning = defineCommand({
  name: "search-meaning",
  summary: "Notes close in meaning to a search, other than those text search found",
  input: z.object({
    query: z.string().min(1).describe("What to look for"),
    found: z.array(z.string()).default([]).describe("Notes text search already found, left out"),
    limit: z.number().int().positive().max(20).default(5).describe("How many results"),
    min: z.number().min(-1).max(1).optional().describe("Leave out results scoring below this"),
    close: z
      .boolean()
      .default(false)
      .describe("Only notes close enough for the command bar's Close in meaning (its cut-off)"),
    tab: z
      .string()
      .max(100)
      .optional()
      .describe("Whose search: a newer one from the same tab replaces a waiting one"),
    public: z.boolean().default(false).describe("Leave private notes out"),
  }),
  output: searchMeaningOut,
  positional: ["query"],
  effects: { vault: "read", cache: "read" },
  // Only when the user asks: it quotes private notes in the granted terminal (section 9, rule 8).
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  feature: PIECE,
  run: (ctx, { query, found, limit, min, close, tab, public: publicOnly }) =>
    meaningFor(ctx, {
      query,
      found,
      limit,
      close,
      publicOnly,
      // Each terminal call its own, so two at once never replace each other.
      tab: tab ?? terminalTab(),
      ...(min !== undefined ? { min } : {}),
    }),
  format: formatMeaning,
});

const statusNow = (ctx: Context): MeaningStatus =>
  ctx.options.meaning?.status() ?? meaningStatusHere(ctx.cacheDir(), machineDir(), modelHere());

/** After a no, the offer comes back at most once a week (section 3). */
export const OFFER_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Whether the file is offered (the bar's row, Settings' line) and whether the install asks. Neither
 * while the file is here, coming, or wanted; the install asks only someone who never answered, and
 * the offer comes back a week after a no.
 */
function offerOf(
  model: MeaningStatus["model"],
  wanted: boolean,
  failed?: string,
  now = Date.now(),
) {
  if (model === "here" || model === "getting") return { ask: false, offer: false };
  // A damaged file was wanted once, and a download that failed was asked for: both are offered
  // again (the retry), whatever was said since (Codex, step 8, finding 5).
  if (model === "damaged" || (wanted && failed)) return { ask: false, offer: true };
  // Wanted and not failed: the yes is kept and the server gets it at its start.
  if (wanted) return { ask: false, offer: false };
  const no = declinedAt(BGE_M3, machineDir());
  return { ask: !no, offer: !no || now - no.getTime() >= OFFER_AGAIN_MS };
}

export const meaningStatus = defineCommand({
  name: "meaning status",
  summary: "Whether search by meaning's model is here, its download, and how far reading has got",
  input: z.object({}),
  output: z.object({
    model: z.enum(["here", "missing", "getting", "damaged"]),
    got: z.number(),
    size: z.number(),
    failed: z.string().optional(),
    wanted: z.boolean(),
    warm: z.boolean(),
    reading: z.boolean(),
    read: z.number(),
    total: z.number(),
    pieces: z.number(),
    complete: z.boolean(),
    unreadable: z.number(),
    paused: z.enum(["writing", "battery"]).optional(),
    /**
     * The file is offered: not here, not wanted (or wanted and its download failed), and no no in
     * the last week. Missing from a server of the version before (an update, before its restart):
     * read as not offered rather than refuse the whole answer (Codex, step 8, finding 7).
     */
    offer: z.boolean().default(false),
    /** False for a terminal without access to private notes: the counts are left out. */
    counted: z.boolean(),
  }),
  effects: { vault: "none", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  noNoteData: true,
  // Its counts cover private notes: a terminal without the grant gets the model's state only, and
  // nothing at all if the grant changed while it ran.
  byGrant: true,
  feature: PIECE,
  run: (ctx) => {
    const s = statusNow(ctx);
    const { offer } = offerOf(s.model, s.wanted, s.failed);
    if ((ctx.options.client ?? "cli") !== "cli" || readGrant(vaultFor(ctx), "cli").granted)
      return { ...s, offer, counted: true };
    return {
      ...s,
      offer,
      reading: false,
      read: 0,
      total: 0,
      pieces: 0,
      complete: false,
      unreadable: 0,
      counted: false,
    };
  },
  format: (o) =>
    [
      o.model === "here"
        ? "The model for search by meaning is on this computer."
        : o.model === "getting"
          ? `Getting the model: ${MB(o.got)} of ${MB(o.size)} MB.`
          : o.model === "damaged"
            ? "The file for search by meaning is damaged. Get it again with: pompom meaning get"
            : `The model is not here yet. Get it (${MB(o.size)} MB, once) with: pompom meaning get${o.failed ? `\nThe last try failed: ${o.failed}.` : ""}`,
      !o.counted
        ? "How far reading has got is shown with access to private notes."
        : o.reading
          ? `Reading your notes: ${o.read} of ${o.total}.`
          : o.complete
            ? `Your notes are read: ${o.pieces} pieces.`
            : o.pieces > 0
              ? `${o.pieces} pieces read so far.`
              : "No notes read yet.",
      ...(o.unreadable ? [`${o.unreadable} could not be read.`] : []),
    ].join("\n"),
});

export const meaningGet = defineCommand({
  name: "meaning get",
  summary: `Get search by meaning's model (${recordMB(BGE_M3)} MB, once)`,
  input: z.object({}),
  output: z.object({ done: z.enum(["getting", "got", "stopped"]) }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  noNoteData: true,
  feature: PIECE,
  async run(ctx) {
    const service = ctx.options.meaning;
    // The server gets it in the background, the yes kept until it is here; the terminal without a
    // server gets it here, saying how far it has got.
    if (service) {
      service.get();
      return { done: "getting" as const };
    }
    markWanted(BGE_M3, machineDir());
    let said = 0;
    // `meaning stop` in another terminal withdraws the yes: this download sees it and stops.
    const stop = new AbortController();
    // Looked at once a second on a timer, so a stalled download stops too (Codex recheck).
    const look = setInterval(() => {
      if (!isWanted(BGE_M3, machineDir())) stop.abort();
    }, 1000);
    try {
      await getModelFiles(BGE_M3, {
        dir: modelHere(),
        signal: stop.signal,
        onProgress: (got, total) => {
          const pct = Math.floor((100 * got) / total);
          if (pct >= said + 10 || got === total) {
            said = pct;
            ctx.options.progress?.(`${MB(got)} of ${MB(total)} MB`);
          }
        },
      });
    } catch (e) {
      if (stop.signal.aborted) return { done: "stopped" as const };
      if (e instanceof FetchFailed)
        throw new CommandError("failed", `Couldn't get the file: ${e.message}.`);
      throw e;
    } finally {
      clearInterval(look);
    }
    // An abort after the file was whole changes nothing: the file is checked and kept, and the yes
    // has been let go of. (Removing it then could delete a good model when a server's start let
    // the yes go while this one was checking files already here; Claude review.)
    return { done: "got" as const };
  },
  format: (o) =>
    o.done === "getting"
      ? "Getting the file for search by meaning. See how far with: pompom meaning status"
      : o.done === "stopped"
        ? "Stopped."
        : "The file for search by meaning is here.",
});

export const meaningStop = defineCommand({
  name: "meaning stop",
  summary: "Stop getting search by meaning's model, and withdraw the yes",
  input: z.object({}),
  output: z.object({ done: z.literal("stopped") }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  noNoteData: true,
  feature: PIECE,
  run(ctx) {
    const service = ctx.options.meaning;
    // With no server, a download in another terminal sees the yes withdrawn and stops there.
    if (service) service.stop();
    else clearWanted(BGE_M3, machineDir());
    return { done: "stopped" as const };
  },
  format: () =>
    "Stopped. A download under way stops within moments; Pompom will not get the file unless you ask again.",
});

export const meaningOffer = defineCommand({
  name: "meaning offer",
  summary: "Whether to offer search by meaning's file, or the person's yes or no to it",
  input: z.object({
    /** Yes: the file is got (by the server, now or at its next start). No: offered again in a week. */
    answer: z.enum(["yes", "no"]).optional(),
  }),
  output: z.object({
    /** The install asks: nobody here has answered yet. */
    ask: z.boolean(),
    offer: z.boolean(),
    /** The install's question, in the file's real size. */
    question: z.string(),
  }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  noNoteData: true,
  feature: PIECE,
  run(ctx, input) {
    const service = ctx.options.meaning;
    if (input.answer === "yes") {
      // With the server, Get it; without, the yes is kept and the server gets it at its start, so
      // the install never waits for the file (section 4).
      if (service) service.get();
      else markWanted(BGE_M3, machineDir());
    } else if (input.answer === "no") markDeclined(BGE_M3, machineDir());
    const s = service?.status();
    const here = modelStateOf(BGE_M3, modelHere()).state;
    const o = offerOf(
      s?.model ?? (here === "here" || here === "getting" ? here : "missing"),
      s?.wanted ?? isWanted(BGE_M3, machineDir()),
      s?.failed,
    );
    return {
      ...o,
      // The card's words (23 November 2026), as a question, "(suggested)" on the answer; Return says yes.
      question: `Search by meaning: let Pompom understand what your notes mean, not just their words, in any language. One-time download of a ${recordMB(BGE_M3)} MB model file; it runs on this computer. Download it? (suggested)`,
    };
  },
  format: (o) =>
    o.ask
      ? `Not asked yet. ${o.question}\nYes: pompom meaning offer --answer yes`
      : o.offer
        ? `Offered again. Get it with: pompom meaning get`
        : "Not offered: the file is here or coming, or you said no in the last week.",
});

export const meaningRemove = defineCommand({
  name: "meaning remove",
  summary: `Remove search by meaning's model (${recordMB(BGE_M3)} MB) from this computer`,
  input: z.object({}),
  output: z.object({ done: z.literal("removed") }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  noNoteData: true,
  feature: PIECE,
  async run(ctx) {
    const service = ctx.options.meaning;
    if (service) await service.remove();
    else {
      clearWanted(BGE_M3, machineDir());
      removeModel(modelHere());
    }
    return { done: "removed" as const };
  },
  format: () => "Removed. Text search works as before; get the file again with: pompom meaning get",
});

export const meaningBuild = defineCommand({
  name: "meaning build",
  summary:
    "Read the whole vault for search by meaning here in the terminal, with no server running",
  input: z.object({}),
  output: z.object({ pieces: z.number(), complete: z.boolean() }),
  effects: { vault: "read", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  feature: PIECE,
  async run(ctx) {
    const make = ctx.options.makeMeaningEmbedder;
    if (!make) throw new CommandError("refused", "This Pompom cannot run the model here.");
    if (modelStateOf(BGE_M3, modelHere()).state !== "here")
      throw new CommandError(
        "refused",
        `Search by meaning needs a ${recordMB(BGE_M3)} MB file, once. Get it with: pompom meaning get`,
      );
    // Never beside a running server, whose own reader writes the pieces; the lock also refuses it
    // while any other reader holds them.
    if (recordedServer(ctx.cacheDir()))
      throw new CommandError("refused", "Pompom is running and reads your notes itself.");
    const { takeLock, LockHeld } = await import("../related/lock.ts");
    let release: () => void;
    try {
      release = takeLock(join(ctx.cacheDir(), "meaning-lock.db"));
    } catch (e) {
      if (e instanceof LockHeld)
        throw new CommandError("refused", "Pompom is already reading your notes.");
      throw e;
    }
    let embedder: Awaited<ReturnType<typeof make>> | undefined;
    let store: MeaningStore | undefined;
    try {
      embedder = await make();
      store = new MeaningStore(ctx.cacheDir());
      const reader = new MeaningReader({
        vault: ctx.vault(),
        store,
        embedder,
        // A day's long passages read too while filing by meaning is on, as the server's reader
        // does, so a terminal alone can offer a Maybe (Codex review, #9).
        ...((ctx.options.features ?? featuresAtStart())["filing-meaning"] === true
          ? { dayPassages: dayPassagesForMeaning }
          : {}),
        post: (e) => {
          // Counts cover private notes: said only while the terminal still has the grant, checked
          // and said under the grant lock so a revocation cannot fall between (Codex recheck).
          if (e.type !== "progress") return;
          // A vault with no id yet has no grant to check: no progress said, the build goes on.
          let id: string;
          try {
            id = vaultFor(ctx);
          } catch {
            return;
          }
          try {
            withGrantLock(id, () => {
              if (readGrant(id, "cli").granted)
                ctx.options.progress?.(`${e.read} of ${e.total} notes`);
            });
          } catch {
            // The grants busy for long: that line of progress is left out, the build goes on.
          }
        },
      });
      await reader.queueAll();
      const pieces = (
        store.db.prepare("select count(*) as n from pieces where gen = ?").get(reader.gen) as {
          n: number;
        }
      ).n;
      return { pieces, complete: store.isComplete(reader.gen) };
    } finally {
      try {
        store?.close();
        await embedder?.close();
      } finally {
        release();
      }
    }
  },
  format: (o) =>
    o.complete
      ? `Read your notes: ${o.pieces} pieces.`
      : `Read ${o.pieces} pieces; some notes could not be read.`,
});

export const MEANING_COMMANDS = [
  searchMeaning,
  meaningStatus,
  meaningGet,
  meaningStop,
  meaningOffer,
  meaningRemove,
  meaningBuild,
] as unknown as Command[];
