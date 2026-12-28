import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { filedFrom } from "../filing/covered.ts";
import { nightFilingOn } from "../filing/feature.ts";
import {
  matchesInNote,
  type Quote,
  search as runSearch,
  type SearchOptions,
  type SearchResult,
} from "../search/search.ts";
import { barLaneReady, searchInBarLane, warmBarLane } from "../search/search-thread.ts";
import type { SearchIndex } from "../search/store.ts";
import { macZone } from "../tasks/clock.ts";
import { shownWords } from "../tasks/shown-words.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import type { Context } from "./context.ts";
import {
  formatMeaning,
  PIECE as MEANING,
  meaningFor,
  searchMeaningOut,
  terminalTab,
} from "./meaning-commands.ts";
import { CommandError, defineCommand } from "./registry.ts";

const quoteWords = z.object({
  text: z.string(),
  highlights: z.array(z.tuple([z.number(), z.number()])),
});

const result = z.object({
  /**
   * A note, words on a page of a PDF in the vault (`page`), or words read from a picture in it; a
   * note when not said.
   */
  kind: z.enum(["note", "pdf", "picture"]).optional(),
  page: z.number().int().positive().optional(),
  /** For a PDF or a picture: the hash of its bytes as the index read them (its text's). */
  hash: z.string().optional(),
  path: z.string(),
  title: z.string(),
  aliases: z.array(z.string()),
  folder: z.string(),
  /** Private, or not known to be public: for Pompom's screens and the granted terminal only. */
  private: z.boolean(),
  score: z.number(),
  passage: z.object({
    ...quoteWords.shape,
    /** How a screen shows it, where that differs: a table's row as pairs, no codes. */
    shown: quoteWords.optional(),
    headingPath: z.array(z.string()),
    line: z.number(),
  }),
  matches: z.number(),
  why: z.enum(["title", "heading", "text", "typo", "day", "pdf", "picture"]),
  /** For a picture: a note that shows it, and the line it is shown on, to open the hit there. */
  shownIn: z
    .object({ path: z.string(), title: z.string(), line: z.number(), private: z.boolean() })
    .optional(),
  /** For a note: its passage is the text of this picture it shows, on that line. */
  picture: z.object({ path: z.string(), line: z.number() }).optional(),
  /**
   * A passage of a daily note that night filing shows in other notes: "Also in Gripper" under it
   * (docs/night-filing-plan.md, section 6). Pompom's own screens only, never the scoped form.
   */
  alsoIn: z
    .array(z.object({ path: z.string(), title: z.string(), private: z.boolean() }))
    .optional(),
});

/**
 * A search for Pompom's own screens, in the bar's own worker (docs/ask-followups-plan.md, section
 * 6), so a keystroke never waits behind Ask's builds on the main thread. Taken only when the
 * worker searched the state of the index this request began at and nothing has moved since (its
 * change counter, its names and its PDF pages), so the screen gets exactly what a search here would give;
 * otherwise, or with no answer, the main thread searches as before. The terminal, headless or
 * through the server, searches here: a worker's start costs it more than a search.
 */
async function searched(
  ctx: Context,
  idx: SearchIndex,
  query: string,
  options: SearchOptions,
): Promise<SearchResult[]> {
  if (ctx.options.client !== "browser" || ctx.options.index === undefined)
    return runSearch(idx, query, options);
  // A worker not yet ready (none, or one still opening its index) would make this keystroke wait
  // for it: searched here, and the worker started for the next.
  if (!barLaneReady(idx)) {
    void warmBarLane(idx);
    return runSearch(idx, query, options);
  }
  const revision = idx.changeCounter();
  const names = idx.namesGeneration();
  // PDF pages, read in batches and mended, can move without the counter (Codex review).
  const attachments = options.pdfs || options.pictures;
  const pdfs = attachments ? idx.pdfSearchState() : "";
  const off = await searchInBarLane(idx, query, options);
  if (
    off !== undefined &&
    off !== "superseded" &&
    off.revision === revision &&
    idx.changeCounter() === revision &&
    idx.namesGeneration() === names &&
    (attachments ? idx.pdfSearchState() : "") === pdfs
  )
    return off.results;
  // A newer keystroke replaced this one and the tab has cancelled it: no one reads the answer.
  if (off === "superseded" && ctx.options.signal?.aborted) return [];
  return runSearch(idx, query, options);
}

/** Each daily note's result with the notes its passage is filed in, if any. */
function withFiled(ctx: Context, index: SearchIndex, results: SearchResult[]) {
  if (!nightFilingOn(ctx)) return results;
  const read = (path: string) => {
    try {
      return ctx.vault().read(path);
    } catch {
      return undefined;
    }
  };
  return results.map((r) => {
    if (dayOfPath(r.path) === undefined) return r;
    const line = r.passage.line;
    const b = filedFrom(index, read, r.path).find((x) => line >= x.lines[0] && line <= x.lines[1]);
    if (!b) return r;
    const alsoIn: { path: string; title: string; private: boolean }[] = [];
    for (const e of b.embeds)
      if (!alsoIn.some((n) => n.path === e.path))
        alsoIn.push({ path: e.path, title: e.title, private: e.private });
    return { ...r, alsoIn };
  });
}

/** The passage with the matched words marked, for a terminal. */
function marked(quote: Quote): string {
  const { text, highlights } = quote.shown ?? quote;
  let out = "";
  let at = 0;
  for (const [s, e] of highlights) {
    if (s < at) continue;
    out += `${text.slice(at, s)}[${text.slice(s, e)}]`;
    at = e;
  }
  return (out + text.slice(at)).replace(/\s+/g, " ");
}

export const search = defineCommand({
  name: "search",
  summary: "Search the vault",
  input: z.object({
    query: z.string().min(1).describe("What to look for"),
    limit: z.number().int().positive().max(200).default(20).describe("How many results"),
    inside: z.string().optional().describe("A note's path: list every match inside it instead"),
    pdfs: z
      .boolean()
      .optional()
      .describe("Also words on the pages of the vault's PDFs (the terminal always has them)"),
    pictures: z
      .boolean()
      .optional()
      .describe("Also words read from the vault's pictures (the terminal always has them)"),
    meaning: z
      .boolean()
      .optional()
      .describe("Also up to five notes close in meaning that the words did not find"),
  }),
  output: z.object({
    results: z.array(result),
    /** With `inside`: every matching paragraph of that note, in its order. */
    inside: z
      .object({
        path: z.string(),
        total: z.number(),
        matches: z.array(result.shape.passage),
      })
      .optional(),
    /** With `meaning`: the notes close in meaning, other than those above (search-meaning). */
    meaning: searchMeaningOut.optional(),
  }),
  positional: ["query"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { query, limit, inside, pdfs: asked, pictures: askedPictures, meaning }) {
    if (meaning && inside !== undefined)
      throw new CommandError("usage", "--meaning and --inside are not given together.");
    if (meaning && (ctx.options.features ?? featuresAtStart())[MEANING] !== true)
      throw new CommandError(
        "refused",
        "Search by meaning is off on this computer. Turn it on with: pompom features on search-meaning",
      );
    if (inside !== undefined)
      return {
        results: [],
        inside: { path: inside, ...matchesInNote(ctx.index(), query, inside, limit) },
      };
    const idx = ctx.index();
    // PDFs' pages (docs/capture-step4-1b-plan.md, section 4): for the terminal, and for each of
    // Pompom's screens that shows a PDF hit and asks for them (the bar, the search page); a screen
    // that picks a note (moving, filing) never gets one.
    const pdfs = (ctx.options.client ?? "cli") === "cli" || asked === true;
    // Pictures' words (docs/capture-step5-plan.md, part B item 3): the terminal, and each of
    // Pompom's own screens that shows a picture hit as a picture and asks; a screen that picks a
    // note never gets one.
    const pictures = (ctx.options.client ?? "cli") === "cli" || askedPictures === true;
    // One clock and zone for the worker's search and the main thread's, so either ranks and reads
    // "today" as the other would.
    const options = {
      limit,
      now: ctx.now ?? Date.now(),
      zone: macZone(),
      ...(pdfs ? { pdfs: true } : {}),
      ...(pictures ? { pictures: true } : {}),
    };
    const results = withFiled(ctx, idx, await searched(ctx, idx, query, options));
    if (!meaning) return { results };
    // Both halves, as the bar shows them: the notes the words found, then those close in meaning.
    const found = results.flatMap((r) => (r.kind && r.kind !== "note" ? [] : [r.path]));
    return {
      results,
      meaning: await meaningFor(ctx, { query, found, limit: 5, tab: terminalTab() }),
    };
  },
  async scoped({ scope, now, settle }, { query, limit, inside, meaning }) {
    // Never by meaning outside Pompom's screens and the granted terminal (rule 8).
    if (meaning)
      throw new CommandError(
        "refused",
        "Search by meaning is only on Pompom's own screens and in a terminal with Private access.",
      );
    if (inside !== undefined)
      return {
        results: [],
        inside: { path: inside, ...scope.matchesInNote(query, inside, limit) },
      };
    // PDFs' pages and pictures' words too, each checked against the vault before it is answered
    // (Scope.search), once the index has taken in every change seen so far.
    await settle?.();
    return {
      results: scope.search(query, {
        limit,
        pdfs: true,
        pictures: true,
        ...(now !== undefined ? { now } : {}),
      }),
    };
  },
  format: (o) =>
    o.meaning
      ? `${o.results.length === 0 ? "No notes with these words." : textResults(o.results)}\n\nClose in meaning:\n${formatMeaning(o.meaning)}`
      : o.inside
        ? o.inside.matches.length === 0
          ? `No matches in ${o.inside.path}.`
          : o.inside.matches.map((m) => `${m.line}: ${marked(m)}`).join("\n")
        : o.results.length === 0
          ? "No notes match."
          : textResults(o.results),
});

function textResults(results: z.infer<typeof result>[]): string {
  return results
    .map((r, i) => {
      const where = r.folder ? `  ${r.folder}` : "";
      // A PDF by its file name, as paths are printed, and the page.
      if (r.kind === "picture")
        return `${i + 1}. ${r.path.slice(r.path.lastIndexOf("/") + 1)}, in the picture${where}\n   ${marked(r.passage)}${r.shownIn ? `\n   Shown in ${r.shownIn.title}` : ""}`;
      if (r.kind === "pdf")
        return `${i + 1}. ${r.title}.pdf, page ${r.page}${where}\n   ${marked(r.passage)}`;
      const heading =
        r.passage.headingPath.length > 1
          ? `  § ${shownWords(r.passage.headingPath.slice(1).join(" › "))}`
          : "";
      const also = r.alsoIn?.length
        ? `\n   Also in ${r.alsoIn.map((n) => n.title).join(", ")}`
        : "";
      return `${i + 1}. ${r.title}${where}${heading}\n   ${marked(r.passage)}${also}`;
    })
    .join("\n");
}
