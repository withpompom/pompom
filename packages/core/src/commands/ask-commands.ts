// Ask (step 16): an answer from your notes with checked citations, and saving it as a note. The
// terminal has Ask from step 17 (decision, 8 October 2026), through the server only, with
// `--save` in the same run: an answer's id is a token for the browser shown it, never printed.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import {
  type AskAnswer,
  AskChanged,
  AskExpired,
  AskNothingFound,
  type AskProgress,
  ask,
  questionTitle,
  saveAnswer,
  shownNumbers,
} from "../models/ask.ts";
import { checkChain, routeFor } from "../models/ask-chain.ts";
import { exportThread, KeepChanged, keepThread } from "../models/ask-keep.ts";
import { PutRefused, putAcceptId, putInto, putPreview } from "../models/ask-put.ts";
import {
  askInThread,
  ThreadBusy,
  ThreadClosed,
  ThreadMoved,
  ThreadNotFound,
} from "../models/ask-thread.ts";
import { AskCancelled } from "../models/call.ts";
import { BoundaryError, type MeaningFinder } from "../privacy/boundary.ts";
import { visible } from "../privacy/bundle-format.ts";
import type { Thread, ThreadOwner } from "../write/ask-threads.ts";
import { WriteConflict } from "../write/writer.ts";
import type { Context } from "./context.ts";
import { meaningFor } from "./meaning-commands.ts";
import { asCommandError } from "./provider-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

/**
 * Words, or a citation (docs/ask-signature-plan.md, part B): a citation's `words` are the passage's
 * own words its quotation named; `noSource` marks words of a sentence citing nothing, `gap` those
 * saying what the notes do not hold.
 */
const segment = z.union([
  z.object({
    text: z.string(),
    noSource: z.literal(true).optional(),
    gap: z.literal(true).optional(),
  }),
  z.object({
    cite: z.number(),
    words: z.string().optional(),
    /** A table's row: the cells the quotation covers (docs/ask-tables-plan.md, step 3). */
    cells: z
      .array(z.object({ column: z.number(), from: z.number(), to: z.number(), text: z.string() }))
      .optional(),
  }),
]);
const source = z.object({
  n: z.number(),
  path: z.string(),
  title: z.string(),
  headingPath: z.array(z.string()),
  pos: z.number(),
  /** The paragraph's first line now, to open the note there. */
  line: z.number().optional(),
  status: z.enum(["verified", "moved"]),
  now: z.string().optional(),
  kind: z.enum(["yours", "clip", "answer", "agent", "pdf"]),
  /** An agent's note: who made it, and whether you have written in it since (23 November 2026). */
  madeBy: z.string().optional(),
  editedByYou: z.literal(true).optional(),
  /** A PDF's page (docs/capture-step4-1b-plan.md, section 8). */
  page: z.number().optional(),
  modified: z.number().optional(),
  /**
   * A table's row: its line, its table's header line and its line as written now
   * (docs/ask-tables-plan.md, step 3).
   */
  row: z.object({ line: z.number(), tableLine: z.number(), text: z.string() }).optional(),
});

function fail(error: unknown): unknown {
  if (error instanceof AskCancelled) return new PlainError("conflict", error.message);
  if (error instanceof AskChanged) return new PlainError("conflict", error.message);
  if (error instanceof ThreadNotFound) return new PlainError("not_found", error.message);
  if (error instanceof ThreadBusy || error instanceof ThreadMoved)
    return new PlainError("conflict", error.message);
  // Why it is closed goes with it, so the bar can offer Ask again without private notes beside the line.
  if (error instanceof ThreadClosed)
    return new PlainError("refused", error.message, { thread: error.why });
  if (error instanceof PutRefused) return new PlainError(error.code, error.message);
  if (error instanceof KeepChanged) return new PlainError("conflict", error.message);
  if (error instanceof WriteConflict)
    return new PlainError("conflict", "The note changed since it was shown. Look again.");
  // The boundary's "not ready" and "try again" messages are fixed text naming no note.
  if (error instanceof BoundaryError && error.reason === "held")
    return new PlainError("conflict", error.message, { check: "held" });
  if (error instanceof AskExpired) return new PlainError("refused", error.message);
  return asCommandError(error);
}

/**
 * How many characters of a selection Ask about this sends (docs/private-strictness-plan.md, card 3):
 * a long passage whole, the selection bar cutting a longer one at a word.
 */
export const ABOUT_MAX = 4000;

export const askCommand = defineCommand({
  name: "ask",
  summary: "Answer a question from your notes, citing them (private notes are never sent)",
  input: z.object({
    question: z.string().min(1).max(2000).describe("Your question"),
    about: z
      .string()
      .max(ABOUT_MAX)
      .optional()
      .describe("Words you selected and sent with Ask about this (the browser)"),
    from: z
      .string()
      .max(1000)
      .optional()
      .describe("The note or opened file those words came from (the browser)"),
    follow: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe("Ask a follow-up in this conversation (its id, from an earlier answer)"),
    withModelKnowledge: z
      .boolean()
      .default(false)
      .describe("Also what the model knows: paragraphs citing no note are the model's"),
    save: z.boolean().default(false).describe("Save the answer as a note in Answers/ (terminal)"),
    stream: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,40}$/)
      .optional()
      .describe("Show the answer as it is written on the page that asked (Pompom's own screen)"),
  }),
  output: z.object({
    found: z.boolean(),
    id: z.string().optional(),
    /** The conversation it belongs to, to follow it up; its turn, from 1. */
    thread: z.string().optional(),
    turn: z.number().optional(),
    withModelKnowledge: z.boolean().optional(),
    question: z.string(),
    about: z.string().optional(),
    phrases: z.array(z.string()),
    segments: z.array(segment),
    sources: z.array(source),
    removed: z.number(),
    /** Citations the model gave with no quotation, kept with no words to light (part B). */
    unquoted: z.number().optional(),
    /** Citations dropped because their quotation is not in the passage (part B). */
    quotesDropped: z.number().optional(),
    notesSent: z.number(),
    costMicro: z.number().optional(),
    /** Words from screenshots were left out, the screenshots setting being off. */
    screenshotsLeftOut: z.literal(true).optional(),
    /** Where `--save` saved it. */
    saved: z.string().optional(),
  }),
  positional: ["question"],
  effects: { vault: "write", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  needsVault: true,
  async run(ctx: Context, { question, about, from, follow, withModelKnowledge, save, stream }) {
    const terminal = (ctx.options.client ?? "cli") === "cli";
    const screen = ctx.options.client === "browser";
    if (terminal && !ctx.options.transport) throw new PlainError("refused", NEEDS_SERVER);
    // Quoted words belong to the browser's Ask about this; the terminal has no selection.
    if (terminal && (about || from))
      throw new PlainError("refused", "Quoted words are for the browser.");
    const threads = followUpsOn(ctx);
    // Switched off: a follow-up never quietly becomes a fresh question.
    if (!threads && (follow || withModelKnowledge)) throw new PlainError("refused", FOLLOW_UPS_OFF);
    const meaning = meaningForAsk(ctx);
    try {
      const common = {
        question,
        ...(about ? { about } : {}),
        ...(from ? { from } : {}),
        vault: ctx.vault(),
        index: ctx.index(),
        keychain: ctx.keychain(),
        transport: ctx.transport(),
        records: ctx.writer().records,
        now: ctx.now,
        signal: ctx.options.signal,
        ...(meaning ? { meaning } : {}),
        // The question's own searches begin while the model writes its search phrases: the same
        // passages are sent, about 0.3 s sooner (15 November 2026, (a); ask-signature-plan.md).
        speed: { searchEarly: true },
        // The answer as it is written, to the page that asked only (part L).
        ...(screen && stream && ctx.options.askProgress
          ? {
              progress: (p: AskProgress) => ctx.options.askProgress?.(stream, p),
            }
          : {}),
      };
      const a = threads
        ? await askInThread({
            ...common,
            threads: ctx.writer().records.threads,
            owner: ownerOf(ctx),
            ...(follow ? { thread: follow } : {}),
            withModelKnowledge,
          })
        : await ask(common);
      if (!terminal) return { found: true, ...a };
      const saved =
        save &&
        saveAnswer({
          id: a.id,
          vault: ctx.vault(),
          index: ctx.index(),
          writer: ctx.writer(),
          now: ctx.now,
        }).path;
      return forTerminal(a, saved || undefined);
    } catch (error) {
      if (error instanceof AskNothingFound) return nothingFound(question, error.phrases);
      throw fail(error);
    }
  },
  // The terminal without the grant: the restricted Ask service, then a check of every note the
  // model was sent, in the same step as the answer is written.
  async scoped(sctx, { question, about, from, follow, withModelKnowledge, save }) {
    if (!sctx.ask || !sctx.beforeWrite)
      throw new CommandError("refused", "Ask Pompom is not available here.");
    if (about || from) throw new PlainError("refused", "Quoted words are for the browser.");
    try {
      const r = await sctx.ask({
        question,
        save,
        ...(follow ? { follow } : {}),
        ...(withModelKnowledge ? { withModelKnowledge } : {}),
      });
      sctx.beforeWrite(() => {
        try {
          r.check();
        } catch (error) {
          throw r.path
            ? new PlainError(
                "conflict",
                `A note this answer used changed, so it is not shown here. It was saved as ${r.path}.`,
              )
            : fail(error);
        }
      });
      return forTerminal(r.answer, r.path);
    } catch (error) {
      if (error instanceof AskNothingFound) return nothingFound(question, error.phrases);
      throw fail(error);
    }
  },
  format: (o) => {
    if (!o.found)
      return "Nothing in your notes to answer that from.\n\nAsk does not read PDFs or pictures yet. Search does.";
    const follow = o.thread ? ["", `To follow it up: pompom ask "…" --follow ${o.thread}`] : [];
    const shown = shownNumbers(o.sources);
    const answer = visible(
      o.segments.map((s) => ("cite" in s ? `[${shown(s.cite)}]` : s.text)).join(""),
    );
    const sources = o.sources.map((s) => {
      const heading = s.headingPath.length ? ` › ${s.headingPath.join(" › ")}` : "";
      const where = s.now ? ` (now ${s.now})` : s.status === "moved" ? " (moved in the note)" : "";
      const kind =
        s.kind === "clip"
          ? ", from outside"
          : s.kind === "answer"
            ? ", a saved answer"
            : s.kind === "agent"
              ? ", an agent's note"
              : "";
      // A PDF's page: its file and page, from outside (its words are data).
      if (s.kind === "pdf")
        return visible(
          `[${shown(s.n)}] ${s.path}${s.page ? `, page ${s.page}` : ""}, from outside`,
        );
      return visible(`[${shown(s.n)}] ${s.path}${heading}${where}${kind}`);
    });
    return [
      answer.trim(),
      ...(sources.length ? ["", "Sources:", ...sources] : []),
      ...(o.screenshotsLeftOut
        ? [
            "",
            "Words from screenshots were left out: the screenshots setting is off. Change it with pompom settings set screenshots_to_cloud on.",
          ]
        : []),
      ...(o.saved ? ["", `Saved as ${visible(o.saved)}.`] : []),
      ...follow,
    ].join("\n");
  },
});

const FOLLOW_UPS_OFF = "Follow-up questions are switched off in this Pompom.";

/** Whether follow-ups are on in this process: the `ask-followups` piece, checked when Ask runs. */
export const followUpsOn = (ctx: Context) =>
  (ctx.options.features ?? featuresAtStart())["ask-followups"] === true;

/** Who a thread belongs to: this vault, and the browser or the terminal. */
export const ownerOf = (ctx: Context): ThreadOwner => ({
  vault: ctx.vault().root,
  client: (ctx.options.client ?? "cli") === "cli" ? "terminal" : "browser",
});

const NEEDS_SERVER =
  "Ask Pompom from the terminal needs Pompom running. Start it with pompom serve, or keep it running with pompom start.";

/** Ask's output for the terminal: no answer id, which is a token for the browser shown it. */
function forTerminal(a: AskAnswer, saved: string | undefined) {
  const { id: _id, ...rest } = a;
  return { found: true, ...rest, ...(saved ? { saved } : {}) };
}

const nothingFound = (question: string, phrases: string[]) => ({
  found: false,
  question: question.trim(),
  phrases,
  segments: [],
  sources: [],
  removed: 0,
  notesSent: 0,
});

export const askSave = defineCommand({
  name: "ask save",
  summary: "Save an answer shown in the last 30 minutes as a note in Answers/",
  input: z.object({ id: z.string().min(1).max(40) }),
  output: z.object({
    path: z.string(),
    /** Saved in Private/Answers/, because its origin or its words are private or not known. */
    private: z.boolean(),
  }),
  effects: { vault: "write", cache: "read" },
  clients: ["browser"],
  needsVault: true,
  run(ctx: Context, { id }) {
    try {
      return saveAnswer({
        id,
        vault: ctx.vault(),
        index: ctx.index(),
        writer: ctx.writer(),
        now: ctx.now,
      });
    } catch (error) {
      if (error instanceof CommandError) throw error;
      throw fail(error);
    }
  },
  format: (o) =>
    o.private
      ? `Saved as ${o.path}, in Private because of where it came from.`
      : `Saved as ${o.path}.`,
});

/** The title a listing shows: the first question, or nothing when the thread is not public. */
const PRIVATE_TITLE = "A conversation that used private notes";

const listing = z.object({
  id: z.string(),
  title: z.string(),
  turns: z.number(),
  updated: z.number(),
  /** Not wholly public now: it cannot be continued, and its title is withheld in the terminal. */
  private: z.boolean(),
  kept: z.string().optional(),
});

/** One thread as a listing shows it to this client. */
export function listed(ctx: Context, t: Thread, terminal: boolean): z.infer<typeof listing> {
  let open = false;
  try {
    // Whether it can be continued: a cloud call, so screenshot turns by the setting.
    const statuses = checkChain(ctx.vault(), ctx.index(), t.turns, "setting");
    // A private turn found here is kept for good, as it is before a follow-up.
    const marks = statuses.flatMap((x, i) => (x === "private" && !t.turns[i]?.private ? [i] : []));
    if (marks.length)
      ctx
        .writer()
        .records.threads.markPrivate(
          t.id,
          { vault: t.vault, client: t.client },
          marks,
          ctx.now ?? Date.now(),
        );
    open = routeFor(statuses) === "cloud";
  } catch {
    open = false;
  }
  const first = t.turns[0];
  const asked = first ? questionTitle(first.question, first.about) : "";
  return {
    id: t.id,
    // Private titles are allowed on Pompom's own screens; the terminal never shows one.
    title: terminal && !open ? PRIVATE_TITLE : asked,
    turns: t.turns.length,
    updated: t.updatedAt,
    private: !open,
    // Where it was kept is named after its question: withheld wherever the title is.
    ...(t.kept && !(terminal && !open) ? { kept: t.kept } : {}),
  };
}

/** Withheld when any title would read differently now (a thread gone private meanwhile). */
function sameTitles(
  shown: { id: string; title: string; kept?: string | undefined }[],
  now: { id: string; title: string; kept?: string | undefined }[],
): void {
  const key = (l: typeof shown) => JSON.stringify(l.map((t) => [t.id, t.title, t.kept ?? ""]));
  const ids = new Set(now.map((t) => t.id));
  const still = shown.filter((t) => ids.has(t.id));
  if (key(still) !== key(now.filter((t) => still.some((x) => x.id === t.id))))
    throw new PlainError("conflict", "A conversation changed while this ran. Run it again.");
}

export const askList = defineCommand({
  name: "ask list",
  summary: "Your recent conversations with Claude, kept 7 days on this computer",
  input: z.object({}),
  output: z.object({ threads: z.array(listing) }),
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["browser", "cli"],
  needsVault: true,
  feature: "ask-followups",
  run(ctx: Context) {
    const terminal = (ctx.options.client ?? "cli") === "cli";
    const owner = ownerOf(ctx);
    const now = ctx.now ?? Date.now();
    const list = () =>
      ctx
        .writer()
        .records.threads.list(owner, now)
        .map((t) => listed(ctx, t, terminal));
    const threads = list();
    // The terminal's titles are checked again just before they are written out.
    if (terminal) ctx.beforeWrite.push(() => sameTitles(threads, list()));
    return { threads };
  },
  // The terminal without the grant: the same listing, whose titles are already withheld unless the
  // whole conversation is public now.
  scoped(sctx) {
    if (!sctx.askThreads || !sctx.beforeWrite)
      throw new CommandError("refused", "Ask Pompom is not available here.");
    const list = sctx.askThreads.list;
    const threads = list();
    sctx.beforeWrite(() => sameTitles(threads, list()));
    return { threads };
  },
  format: (o) =>
    o.threads.length === 0
      ? "No conversations in the last 7 days."
      : o.threads
          .map(
            (t) =>
              `${t.id}  ${visible(t.title)}  (${t.turns} ${t.turns === 1 ? "question" : "questions"})`,
          )
          .join("\n"),
});

export const askForget = defineCommand({
  name: "ask forget",
  summary: "Erase one of your conversations with Claude from this computer now",
  input: z.object({ id: z.string().min(1).max(40) }),
  output: z.object({ forgotten: z.boolean() }),
  effects: { vault: "none", cache: "read" },
  forAgents: "ask",
  clients: ["browser", "cli"],
  needsVault: true,
  feature: "ask-followups",
  noNoteData: true,
  run(ctx: Context, { id }) {
    if (!ctx.writer().records.threads.forget(id, ownerOf(ctx)))
      throw new PlainError("not_found", new ThreadNotFound().message);
    return { forgotten: true };
  },
  format: () => "Forgotten.",
});

const putShown = z.object({
  id: z.string(),
  thread: z.string().min(1).max(40),
  turn: z.number().int().min(1).max(1000),
  into: z.string().min(1).max(1000),
  at: z.literal("end"),
  text: z.string().max(200_000),
  hash: z.string().max(200),
  revision: z.number().int().min(0),
});

export const askPut = defineCommand({
  name: "ask put",
  summary: "Show how one answer of a conversation would be put at the end of a note",
  input: z.object({
    thread: z.string().min(1).max(40),
    turn: z.number().int().min(1).max(1000),
    into: z.string().min(1).max(1000).describe("The note to put it in"),
  }),
  output: putShown,
  effects: { vault: "read", cache: "read" },
  clients: ["browser"],
  needsVault: true,
  feature: "ask-followups",
  run(ctx: Context, input) {
    try {
      return putPreview(putDeps(ctx), input);
    } catch (error) {
      throw fail(error);
    }
  },
  format: (o) => `Would add to the end of ${visible(o.into)}:\n\n${visible(o.text)}`,
});

export const askPutAccept = defineCommand({
  name: "ask put accept",
  summary: "Put the answer shown into the note, if nothing changed since",
  input: z.object({ id: z.string().min(1).max(40).describe("The preview shown") }),
  output: z.object({ path: z.string(), waiting: z.boolean(), hash: z.string().optional() }),
  effects: { vault: "write", cache: "read" },
  clients: ["browser"],
  needsVault: true,
  feature: "ask-followups",
  async run(ctx: Context, { id }) {
    try {
      // A checkpoint of its own, never one with what you wrote just before or after it: one save
      // point has one name, and the margin would draw your paragraphs as Ask's, or the answer as
      // yours. A history busy for long is not waited for.
      const into = putInto({ owner: ownerOf(ctx) }, id);
      const settled = async () => {
        if (into !== undefined && !ctx.options.typingIn?.([into]).length)
          await soon(ctx.settleHistory([into]));
      };
      await settled();
      const r = putAcceptId(
        { ...putDeps(ctx), ...(ctx.options.typingIn ? { typingIn: ctx.options.typingIn } : {}) },
        id,
      );
      // As the note stands when history gets to it, so an older text never goes in over a later one.
      // Begun now and not waited for: until the page has this answer, a Cmd-Z in the note would take
      // back your own last words and leave the answer in.
      if (!r.waiting) void settled();
      return r;
    } catch (error) {
      throw fail(error);
    }
  },
  format: (o) =>
    o.waiting
      ? `Waiting for the unsaved typing in ${visible(o.path)}.`
      : `Put in ${visible(o.path)}.`,
});

/** Done, failed, or two seconds gone. */
async function soon(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work.catch(() => {}),
    new Promise((r) => {
      timer = setTimeout(r, 2000);
    }),
  ]);
  clearTimeout(timer);
}

const putDeps = (ctx: Context) => ({
  threads: ctx.writer().records.threads,
  owner: ownerOf(ctx),
  vault: ctx.vault(),
  index: ctx.index(),
  writer: ctx.writer(),
  now: ctx.now ?? Date.now(),
});

export const askKeep = defineCommand({
  name: "ask keep",
  summary:
    "Keep a whole conversation with Claude as one note (in Private/Answers/ if it used private notes)",
  input: z.object({ id: z.string().min(1).max(40).describe("The conversation") }),
  output: z.object({ path: z.string(), private: z.boolean() }),
  effects: { vault: "write", cache: "read" },
  // The browser's alone for now: the terminal's form must withhold a private thread's file name.
  clients: ["browser"],
  needsVault: true,
  feature: "ask-followups",
  run(ctx: Context, { id }) {
    try {
      return keepThread(keepDeps(ctx), id);
    } catch (error) {
      throw fail(error);
    }
  },
  format: (o) => `Kept as ${visible(o.path)}.`,
});

export const askExport = defineCommand({
  name: "ask export",
  summary:
    "A conversation with Claude as text to carry on in Claude: the turns not private now, the rest named",
  input: z.object({ id: z.string().min(1).max(40).describe("The conversation") }),
  output: z.object({ text: z.string(), left: z.array(z.number()) }),
  effects: { vault: "read", cache: "read" },
  // Copied by the user in Pompom's own screen; a route out of Pompom (rule 8), so no other client.
  clients: ["browser"],
  needsVault: true,
  feature: "ask-followups",
  run(ctx: Context, { id }) {
    try {
      return exportThread(keepDeps(ctx), id);
    } catch (error) {
      throw fail(error);
    }
  },
  format: (o) => o.text,
});

const keepDeps = (ctx: Context) => ({
  threads: ctx.writer().records.threads,
  owner: ownerOf(ctx),
  vault: ctx.vault(),
  index: ctx.index(),
  writer: ctx.writer(),
  now: ctx.now ?? Date.now(),
});

export const ASK_COMMANDS = [
  askCommand,
  askSave,
  askList,
  askForget,
  askPut,
  askPutAccept,
  askKeep,
  askExport,
];

/**
 * Ask's meaning half (docs/ask-signature-plan.md, part D2): with search by meaning switched on and
 * the server's model worker here, the notes close in meaning to the question, public notes only,
 * past the bar's cut-off for its language. Only their paths and matched words reach Ask, as hints
 * the boundary reads again; with the switch off, or no server, Ask is text only.
 */
function meaningForAsk(ctx: Context): MeaningFinder | undefined {
  if ((ctx.options.features ?? featuresAtStart())["search-meaning"] !== true) return undefined;
  if (!ctx.options.meaning) return undefined;
  return async (query, signal) =>
    (
      await meaningFor(ctx, {
        query,
        found: [],
        limit: 8,
        // A tab of its own: two Asks at once never mark each other's search stale.
        tab: `ask:${randomUUID()}`,
        close: true,
        // A question in one language of a note in another scores under the bar's cut-off: the
        // next best are taken, down to a floor, so Ask has five to read (part D2's diagnosis).
        fill: 5,
        publicOnly: true,
        signal,
      })
    ).results.map((r) => ({ path: r.path, words: r.words }));
}
