// `file` commands (docs/night-filing-plan.md, section 17): a short way into filing your days. `file
// plan` is a dry run that writes nothing at all; `file run` prepares the same suggestions and
// remembers what it showed, so an answer is bound to it. The user's own screens and terminal only: a
// filing's names, reasons and counts are private when anything in it is, so a terminal without
// the Private grant is refused rather than given a part of it.
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { acceptFiling, filedWords, lapseWords } from "../filing/accept.ts";
import { LOOK_BACK_DAYS, PIECE } from "../filing/feature.ts";
import { cutFrom, candidates as filingCandidates, langOn, unitOf } from "../filing/meaning.ts";
import { passagesOf } from "../filing/passages.ts";
import {
  BY_MEANING,
  type Chosen,
  destKey,
  type FilingMeaning,
  type FilingPlan,
  MEANING_PER_LOOK,
  planFiling,
  receivers,
  type Suggestion,
} from "../filing/plan.ts";
import { renameOldSections } from "../filing/rename.ts";
import { OLD_SECTIONS, sectionOf } from "../filing/section.ts";
import { FilingStore, passageKey, shapeOf } from "../filing/store.ts";
import { filedName, settleUnsettled, undoFiling } from "../filing/undo.ts";
import { parseNote, titleOf } from "../markdown/parse.ts";
import { type Answering, finderFrom, placed } from "../meaning/here.ts";
import { readableForMeaning } from "../meaning/reader.ts";
import type { MeaningService } from "../meaning/service.ts";
import { MeaningStore } from "../meaning/store.ts";
import { classifyNote, readPolicy } from "../privacy/classify.ts";
import { BGE_M3, modelDirOf, modelStateOf } from "../related/model.ts";
import { textHash } from "../related/read.ts";
import { macZone, wall } from "../tasks/clock.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { AUTHOR } from "./file-commands.ts";
import { findNote, isPagePath } from "./links-command.ts";
import { defineCommand, PlainError } from "./registry.ts";

const READ = { vault: "read", cache: "read" } as const;
const WRITE = { vault: "write", cache: "read" } as const;

const suggestion = z.object({
  id: z.string(),
  day: z.string(),
  from: z.string(),
  pos: z.number(),
  line: z.number(),
  kind: z.enum(["paragraph", "item"]),
  task: z.boolean(),
  text: z.string(),
  to: z.string(),
  because: z.string(),
  also: z.array(
    z.object({
      id: z.string(),
      to: z.string(),
      because: z.string(),
      oneByOne: z.literal(true).optional(),
    }),
  ),
  /** Not sure enough for Echo in N notes: its own answer, one by one (Day-first item 13). */
  oneByOne: z.literal(true).optional(),
  anchor: z.object({ id: z.string(), added: z.boolean() }),
  entry: z.string(),
  /** Where it will appear in its note (plan item 2). */
  place: z.object({
    where: z.enum(["new section", "top", "below"]),
    heading: z.string(),
    newHeading: z.boolean(),
    above: z.string().optional(),
    below: z.string().optional(),
  }),
  private: z.boolean(),
  /** Found by meaning alone, a Maybe: answered one by one, never by File all. */
  maybe: z.literal(true).optional(),
  /** A Maybe's evidence: the start of the closest passage in the note, as it is now. */
  evidence: z.string().optional(),
});

const planOutput = z.object({
  suggestions: z.array(suggestion),
  questions: z.array(
    z.object({
      day: z.string(),
      from: z.string(),
      pos: z.number(),
      line: z.number(),
      text: z.string(),
      because: z.string(),
      choices: z.array(z.object({ id: z.string(), to: z.string(), because: z.string() })),
      private: z.boolean(),
    }),
  ),
  repairs: z.array(z.object({ from: z.string(), id: z.string(), line: z.number() })),
  days: z.array(z.string()),
  earlier: z.number(),
  /** Paragraphs with nowhere new to go because a note already shows them (the empty card says so). */
  showing: z.number().optional(),
  /** A note's name too short to find a home alone, that a paragraph mentions: the card suggests a link. */
  shortName: z.string().optional(),
  /**
   * Passages filing by meaning would look at whose vectors are not read yet (section 1): the card
   * says how many, with Look again. A count only, never their words.
   */
  meaningUnread: z.number().optional(),
  /** Passages the model failed on when last tried: not counted in meaningUnread. */
  meaningFailed: z.number().optional(),
  /** Whether this look also went by meaning: the card's words say what it looked for (20 November 2026). */
  byMeaning: z.boolean().optional(),
  /**
   * Filing by meaning is on but could not look: the model is not on this computer (`file`), is downloading (`getting`) or damaged
   * (`damaged`); the notes are not read yet (`reading`); or meaning's store could not be read
   * (`unreadable`). The card says so plainly, never a silent nothing (condition 5, 24 November 2026).
   */
  meaningMissing: z.enum(["file", "getting", "damaged", "reading", "unreadable"]).optional(),
});

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .describe("Only this day, as YYYY-MM-DD");

/** The store for filing's records, in the writer's records database. */
export function filingStore(ctx: Context): FilingStore {
  return new FilingStore(ctx.writer().records.db);
}

async function plan(ctx: Context, o: { day?: string | undefined; all?: boolean }) {
  const today = wall(ctx.now, macZone()).slice(0, 10);
  const base = {
    index: ctx.index(),
    writer: ctx.writer(),
    policy: readPolicy(ctx.vault()),
    store: filingStore(ctx),
  };
  const look = { today, now: ctx.now, lookBack: o.all ? 100_000 : LOOK_BACK_DAYS };
  const found = await meaningFor(ctx, base.store, (m) =>
    planFiling({ ...base, meaning: m }, { ...look, ...(o.day ? { day: o.day } : {}) }),
  );
  // Whether meaning was asked of a passage it could not decide: no answer kept and the finder not
  // ready, or a note that may receive not read as it is now. Not a silent nothing: the card says
  // meaning is still reading, with Look again (Codex review, round 3).
  let undecided = false;
  const meaning: FilingMeaning | undefined = found && {
    ...found.meaning,
    candidates(text, skip) {
      const r = found.meaning.candidates(text, skip);
      if (r === undefined) undecided = true;
      return r;
    },
    complete(receives) {
      const c = found.meaning.complete(receives);
      if (!c) undecided = true;
      return c;
    },
  };
  const p = planFiling(
    { ...base, ...(meaning ? { meaning } : {}) },
    { ...look, ...(o.day ? { day: o.day } : {}) },
  );
  // Passages still to be read, or failed, are said by their own counts; otherwise an undecided look
  // is meaning still reading.
  const missing = found
    ? undecided && !found.unread && !found.failed
      ? "reading"
      : undefined
    : meaningMissing(ctx);
  return {
    ...p,
    ...(found?.unread ? { meaningUnread: found.unread } : {}),
    ...(found?.failed ? { meaningFailed: found.failed } : {}),
    ...(found ? { byMeaning: true } : {}),
    ...(missing ? { meaningMissing: missing } : {}),
  };
}

/** Whether this computer's model holds filing by meaning back, as the server or the files say. */
function modelState(ctx: Context): "here" | "missing" | "getting" | "damaged" {
  const service = ctx.options.meaning;
  if (service) return typeof service.status === "function" ? service.status().model : "here";
  const s = modelStateOf(BGE_M3, modelDirOf(BGE_M3, machineDir())).state;
  return s === "here" || s === "getting" ? s : "missing";
}

/**
 * Why filing by meaning gave no answer this look, when its switch is on (condition 5): the model
 * first, else the notes not read yet. Undefined when the switch is off.
 */
function meaningMissing(ctx: Context): z.infer<typeof planOutput>["meaningMissing"] {
  const features = ctx.options.features ?? featuresAtStart();
  if (features["filing-meaning"] !== true) return undefined;
  // Search by meaning reads the notes and holds the model: the user switched it off, so nothing
  // is said; Get it would fail and there is no way back on screen (Claude review, rounds 1 and 2).
  if (features["search-meaning"] !== true) return undefined;
  const m = modelState(ctx);
  if (m === "missing") return "file";
  if (m !== "here") return m;
  // The model here: either nothing is read yet (no store, or no generation to answer from), or
  // meaning's store cannot be opened or read (Claude review).
  if (!existsSync(join(ctx.cacheDir(), "meaning.db"))) return "reading";
  try {
    const store = new MeaningStore(ctx.cacheDir(), { readonly: true });
    try {
      store.answeringGen();
    } finally {
      store.close();
    }
  } catch {
    return "unreadable";
  }
  return "reading";
}

/**
 * Filing by meaning for this look (docs/filing-meaning-plan.md, section 2), when its switch is on
 * and the server's finder can answer: the look is run once to learn what it would ask, each answer
 * not kept yet is found from the passage's stored vectors (no model runs), and the answers are kept
 * by everything that decides them. What it returns answers from the kept answers only, so accepting
 * a Maybe later checks it again against the same answer, unless what decides it has changed.
 */
async function meaningFor(
  ctx: Context,
  store: FilingStore,
  look: (m: FilingMeaning) => unknown,
  /**
   * Work every answer out again from the finder as it is now, kept or not: an answer to a Maybe is
   * checked against the verdict as it stands (section 2.7), not lapsed because the vault's meaning
   * moved on since it was shown (another note read, the Maybe beside it filed).
   */
  fresh = false,
): Promise<{ meaning: FilingMeaning; unread: number; failed: number } | undefined> {
  const kept = keptMeaning(ctx, store, true);
  if (!kept) return undefined;
  const service = ctx.options.meaning;
  const { meaning, keyOf, model, read, failed: failedNow, close } = kept;
  // What this look would ask that is not kept yet, and which of those have no vector read: those
  // are the passages still to be read, counted whether or not the server's finder is here.
  const asks = new Map<string, { text: string; skip: string[] }>();
  // Each passage asked about, once per time it is asked: two with the same words count as two.
  const asked: string[] = [];
  let unread = 0;
  let failed = 0;
  try {
    look({
      ...meaning,
      candidates(text, skip) {
        const list = Array.isArray(skip) ? skip : [...skip];
        const key = keyOf(text, list);
        if (fresh || store.meaningAnswer(key) === undefined) {
          asks.set(key, { text, skip: list });
          asked.push(text);
        }
        return undefined;
      },
    });
    const isRead = new Map<string, boolean>();
    const readNow = (text: string) => {
      let r = isRead.get(text);
      if (r === undefined) {
        r = read(text) !== undefined;
        isRead.set(text, r);
      }
      return r;
    };
    // Not read yet, or failed when the model last tried (told apart on the card): never both.
    const notRead = asked.filter((t) => !readNow(t));
    failed = notRead.filter(failedNow).length;
    unread = notRead.length - failed;
    // Worked out again: what was kept for these goes first, so an answer the finder cannot give
    // now (no vector, the finder not ready, none here) is no answer, never the old one.
    if (fresh) for (const key of asks.keys()) store.forgetMeaningAnswer(key);
    for (const [key, a] of asks) if (!readNow(a.text)) asks.delete(key);
    // At most this many asked of the finder in one look, newest days first (the look asks in that
    // order); the rest on Look again. Answering asks for its own days in full.
    if (!fresh) for (const key of [...asks.keys()].slice(MEANING_PER_LOOK)) asks.delete(key);
    // No server: the terminal's own finder from the stored vectors, as the server's finder worker
    // makes it, so a terminal alone offers and accepts a Maybe too (Codex review, #9).
    if (service?.findStored) await fill(service.findStored.bind(service));
    else if (!service && asks.size > 0) await fill(kept.findHere);
  } finally {
    close();
  }
  return { meaning, unread, failed };

  async function fill(findStored: NonNullable<MeaningService["findStored"]>) {
    for (const [key, a] of asks) {
      const vecs = read(a.text);
      if (!vecs) continue;
      const answers: { path: string; score: number; line: number; noteHash?: string }[][] = [];
      let at: number | undefined;
      for (const v of vecs) {
        const r = await findStored(unitOf(v), model, { limit: 20, skip: a.skip });
        if (r.state !== "ready") break;
        if (r.rev !== undefined) at = at === undefined ? r.rev : Math.min(at, r.rev);
        answers.push(
          r.found.map((f) => ({
            path: f.path,
            score: f.score,
            line: f.line,
            ...(f.noteHash !== undefined ? { noteHash: f.noteHash } : {}),
          })),
        );
      }
      if (answers.length !== vecs.length) continue;
      const found = filingCandidates(
        answers.map((_, i) => Float32Array.of(i)),
        (v) => answers[v[0] as number] ?? [],
        [],
      );
      store.keepMeaningAnswer(at === undefined ? key : keyOf(a.text, a.skip, at), found, ctx.now);
      // Also as the passage's newest answer, which listing reads (#7).
      store.keepMeaningAnswer(keyOf(a.text, a.skip, "latest"), found, ctx.now);
    }
  }
}

/** Meaning's kept answers for filing, when its switch is on and its index is here. */
function keptMeaning(
  ctx: Context,
  store: FilingStore,
  reading = false,
  /**
   * Listing what waits: each passage's newest answer, whatever revision it was made at, so a Maybe
   * shown is not counted changed only because the vault's meaning moved on since; accepting it
   * still works the verdict out again (Codex recheck, #7).
   */
  latest = false,
) {
  const features = ctx.options.features ?? featuresAtStart();
  if (features["filing-meaning"] !== true || features["search-meaning"] !== true) return undefined;
  // Without the meaning file no Maybe appears (section 1), kept answers included, and the plan says
  // why (meaningMissing): the server says whether it has the model; a terminal alone looks for its files.
  if (modelState(ctx) !== "here") return undefined;
  let m: MeaningStore;
  try {
    m = new MeaningStore(ctx.cacheDir(), { readonly: true });
  } catch {
    return undefined;
  }
  // A store that opens but cannot be read (damaged): no answer this look, never a failed look.
  let gen: ReturnType<MeaningStore["answeringGen"]>;
  try {
    gen = m.answeringGen();
  } catch {
    m.close();
    return undefined;
  }
  if (!gen) {
    m.close();
    return undefined;
  }
  const rev = m.revision();
  const model = gen.model;
  // Complete only while every note that may receive is read as it is now, every piece with its
  // vector: a note added or changed since the generation completed, not read yet (or read but its
  // vectors not), makes any margin unsure. Only notes that may receive count (Codex recheck, #2
  // and new 1), asked of the look's own rule, and only for the few notes not covered.
  const uncovered: string[] = [];
  if (gen.complete) {
    try {
      const held = m.coverage(gen.gen);
      const rows = ctx.index().db.prepare("select path, hash from notes").all() as {
        path: string;
        hash: string | null;
      }[];
      for (const r of rows) {
        if (!readableForMeaning(r.path)) continue;
        const h = held.get(r.path);
        // Both hash the note's text as read (UTF-8); meaning's is cut to 32.
        if (!h?.read || (r.hash !== null && r.hash.slice(0, 32) !== h.hash)) uncovered.push(r.path);
      }
    } catch {
      // Unreadable: no answer from meaning this look, and the store let go.
      m.close();
      return undefined;
    }
  }
  const complete = (receives: (path: string) => boolean) =>
    gen.complete && uncovered.every((p) => !receives(p));
  // Only a look that fills answers reads vectors: otherwise the file is let go at once.
  if (!reading) m.close();
  // The skip is the same list for every passage of a day's privacy: hashed once.
  const skipHashes = new WeakMap<string[], string>();
  const skipHash = (skip: string[]) => {
    let h = skipHashes.get(skip);
    if (h === undefined) {
      h = createHash("sha256").update(JSON.stringify(skip)).digest("hex");
      skipHashes.set(skip, h);
    }
    return h;
  };
  // By the revision the answer was made from: the store's now when looking it up, the finder's own
  // when keeping it, so an answer from a finder not yet caught up is never served as current.
  const keyOf = (text: string, skip: string[], at: number | "latest" = rev) =>
    createHash("sha256")
      .update(JSON.stringify([text, model, at, BGE_M3.filing?.version ?? "", skipHash(skip)]))
      .digest("hex");
  // A cache from before passages were kept, opened read-only by the terminal with no server since,
  // has no table for them yet: nothing is read.
  const read = (text: string) => {
    try {
      return m.passageVecs(model, textHash(text));
    } catch {
      return undefined;
    }
  };
  // Whether the model failed on this passage when the reader last tried it.
  const failed = (text: string) => {
    try {
      return m.failedPassages(model, [textHash(text)]).length > 0;
    } catch {
      return false;
    }
  };
  const meaning: FilingMeaning = {
    candidates: (text, skip) => {
      const key = keyOf(text, Array.isArray(skip) ? skip : [...skip], latest ? "latest" : rev);
      const found = store.meaningAnswer(key);
      if (found) store.touchMeaningAnswer(key, ctx.now);
      return found;
    },
    on: (lang) => langOn(BGE_M3.filing, lang),
    cut: (lang, into) => cutFrom(BGE_M3.filing, lang, into),
    complete,
  };
  // The terminal's own finder, made once on first ask from the read-only store, answering from
  // the revision read before it was loaded, as the server's finder worker does.
  let here: (Answering & { rev: number }) | undefined;
  const findHere: NonNullable<MeaningService["findStored"]> = async (v, asker, o) => {
    if (!m.db.open) return { state: "unavailable" };
    if (!here) {
      const at = m.revision();
      try {
        here = { ...finderFrom(m), rev: at };
      } catch {
        // A store the finder cannot load (as the server's finder posts an error): no answer.
        return { state: "unavailable" };
      }
    }
    if (here.model !== null && asker !== here.model) return { state: "other model" };
    const f = here.finder;
    const hits = f && v.length === f.dim ? f.find(v, o?.limit ?? 20, o?.skip ?? []) : [];
    return { state: "ready", found: placed(m, here.gen, hits, here.hashes), rev: here.rev };
  };
  return { meaning, keyOf, model, read, failed, findHere, close: () => m.db.open && m.close() };
}

const strip = (p: FilingPlan & { shown?: unknown; offers?: unknown }): FilingPlan => {
  const { shown: _, offers: __, ...rest } = p;
  return rest;
};

/** The plan with every id, an option's too, as this run's own. */
function ownIds(p: FilingPlan, own: (key: string) => string): FilingPlan {
  return {
    ...p,
    suggestions: p.suggestions.map((x) => ({
      ...x,
      id: own(x.id),
      also: x.also.map((a) => ({ ...a, id: own(a.id) })),
    })),
    questions: p.questions.map((q) => ({
      ...q,
      choices: q.choices.map((c) => ({ ...c, id: own(c.id) })),
    })),
  };
}

/** A run's own id for a suggestion: one card's answers never reach another's. */
const ownId = (run: string) => (key: string) =>
  createHash("sha256").update(`${run}\n${key}`).digest("hex").slice(0, 12);

/** What the terminal says when filing by meaning could not look (condition 5). */
function missingWords(m: NonNullable<z.infer<typeof planOutput>["meaningMissing"]>): string {
  if (m === "unreadable")
    return "Pompom could not read what it knows of your notes' meaning: pompom meaning build reads them again.";
  if (m === "file")
    return "Echoes by meaning need the meaning model on this computer: pompom meaning get";
  if (m === "getting")
    return "The meaning model is still downloading; echoes by meaning start once it is here.";
  if (m === "damaged")
    return "The meaning model on this computer is damaged: pompom meaning get fetches it again.";
  return "Pompom is still reading your notes for meaning; echoes by meaning start when it has.";
}

function formatPlan(o: z.infer<typeof planOutput>): string {
  const lines: string[] = [];
  for (const s of o.suggestions) {
    lines.push(`${s.id}  ${s.day} line ${s.line} → ${titleOf(s.to)}: ${s.because}.`);
    const first = s.text.split("\n")[0] ?? "";
    lines.push(`    ${first.length > 72 ? `${first.slice(0, 71)}…` : first}`);
    if (s.evidence) lines.push(`    Close to what you wrote there: "${s.evidence}"`);
    for (const a of s.also) lines.push(`    ${a.id}  also into ${titleOf(a.to)}? ${a.because}.`);
  }
  for (const q of o.questions) {
    lines.push(
      `${q.day} line ${q.line}: ${q.choices.map((c) => titleOf(c.to)).join(" or ")}? Pompom does not guess.`,
    );
    for (const c of q.choices) lines.push(`    ${c.id}  into ${titleOf(c.to)}: ${c.because}.`);
  }
  for (const r of o.repairs)
    lines.push(
      `${titleOf(r.from)} line ${r.line}: the id ^${r.id} is written twice; repair it first.`,
    );
  if (o.meaningUnread)
    lines.push(
      `${o.meaningUnread} passage${o.meaningUnread === 1 ? " is" : "s are"} still to be read for meaning.`,
    );
  if (o.meaningFailed)
    lines.push(
      `Meaning could not read ${o.meaningFailed} passage${o.meaningFailed === 1 ? "" : "s"}: pompom file plan looks again.`,
    );
  if (o.meaningMissing) lines.push(missingWords(o.meaningMissing));
  if (o.earlier)
    lines.push(
      `Pompom can also look at ${o.earlier} earlier day${o.earlier === 1 ? "" : "s"}: pompom file plan --all`,
    );
  if (lines.length === 0)
    return o.days.length ? "Nothing to show in other notes yet." : "No daily notes to look at.";
  return lines.join("\n");
}

export const filePlan = defineCommand({
  name: "file plan",
  feature: PIECE,
  summary:
    "Which passages of your daily notes Pompom would suggest showing in other notes, and why; writes nothing",
  input: z.object({
    day,
    all: z.boolean().default(false).describe("Look at every earlier day too, not only the last 30"),
  }),
  output: planOutput,
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    await ctx.options.settle?.();
    return strip(await plan(ctx, i));
  },
  format: formatPlan,
});

export const fileRun = defineCommand({
  name: "file run",
  feature: PIECE,
  summary: "Suggest now where passages of your daily notes belong, and remember what was shown",
  input: z.object({
    day,
    all: z.boolean().default(false).describe("Look at every earlier day too, not only the last 30"),
  }),
  output: planOutput.extend({ run: z.string() }),
  effects: READ,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    await ctx.options.settle?.();
    settleUnsettled({ index: ctx.index(), writer: ctx.writer(), store: filingStore(ctx) });
    const p = await plan(ctx, i);
    const store = filingStore(ctx);
    store.forgetMeaningBefore(ctx.now - 7 * 24 * 60 * 60 * 1000);
    // Each run's showing has ids of its own, so one card's answers never reach what another
    // card, or a later run, showed in its place.
    const run = randomBytes(6).toString("hex");
    const own = ownId(run);
    store.forgetBefore(ctx.now - 24 * 60 * 60 * 1000);
    store.show(p.shown.map((x) => ({ ...x, id: own(x.key), run })));
    return { ...ownIds(strip(p), own), run };
  },
  format: formatPlan,
});

const filedOutput = z.object({
  filed: z.array(
    z.object({
      id: z.string(),
      from: z.string(),
      to: z.string(),
      anchor: z.string(),
      line: z.number().optional(),
    }),
  ),
  lapsed: z.array(z.object({ id: z.string(), why: z.string(), words: z.string() })),
  waiting: z.array(z.string()),
  change: z.number().optional(),
  durable: z.boolean().optional(),
});

/**
 * What answering needs. `maybeDays`: the daily notes whose Maybes are being answered, the only
 * ones meaning's verdicts are worked out again for; without them, nothing by meaning is looked at
 * (keep, undo and list never use it, and File all takes no Maybe).
 */
async function deps(ctx: Context, maybeDays: string[] = [], o: { kept?: boolean } = {}) {
  const today = wall(ctx.now, macZone()).slice(0, 10);
  const d = {
    index: ctx.index(),
    writer: ctx.writer(),
    policy: readPolicy(ctx.vault()),
    store: filingStore(ctx),
    today,
    now: ctx.now,
    author: AUTHOR,
    ...(ctx.options.typingIn ? { typingIn: ctx.options.typingIn } : {}),
  };
  settleUnsettled(d);
  // Listing what waits: meaning's kept answers as they stand, nothing asked of the finder.
  if (o.kept) {
    const kept = keptMeaning(ctx, d.store, false, true)?.meaning;
    return kept ? { ...d, meaning: kept } : d;
  }
  // An answer to a Maybe is checked against meaning's verdict worked out again now, from the
  // finder as it is: the same home and the same evidence, or it lapses (section 2.7).
  const days = [...new Set(maybeDays)].flatMap((p) => dayOfPath(p) ?? []);
  if (days.length === 0) return d;
  const found = await meaningFor(
    ctx,
    d.store,
    (m) => {
      for (const day of days)
        planFiling(
          { ...d, meaning: m },
          { today, now: ctx.now, lookBack: LOOK_BACK_DAYS, day, allMaybes: true },
        );
    },
    true,
  );
  return found ? { ...d, meaning: found.meaning } : d;
}

/** Filed or undone: one commit, saying how it was made, as every agent run is. */
async function commit(ctx: Context, paths: string[], message: string) {
  try {
    await ctx.checkpoint(paths, { author: AUTHOR, message });
  } catch {
    // The change is made and journalled; the next checkpoint takes it in.
  }
}

/** The first few words of the paragraph marked `^id` in a day's text, for the foot's row. */
export function firstWords(text: string | null, passage: string, n = 6): string | undefined {
  if (text === null) return undefined;
  const mark = ` ${passage}`;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let at = lines.findIndex((l) => l.trimEnd().endsWith(mark));
  if (at < 0) return undefined;
  // The id ends a paragraph's last line: its first words are on the paragraph's first line, back
  // to a blank line, a heading or the list item it belongs to (Claude's review).
  const starts = (l: string) => /^\s*(?:[-*+]|\d+[.)])\s|^#{1,6}\s/.test(l);
  while (
    at > 0 &&
    !starts(lines[at] as string) &&
    (lines[at - 1] as string).trim() !== "" &&
    !/^#{1,6}\s/.test(lines[at - 1] as string)
  )
    at--;
  const line = (lines[at] as string).trimEnd();
  const own = line.endsWith(mark) ? line.slice(0, -mark.length) : line;
  const plain = own
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, "")
    .replace(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, t, a) => a ?? t)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .trim();
  const words = plain.split(/\s+/).filter(Boolean);
  if (words.length === 0) return undefined;
  // Chinese and other unspaced writing: the first characters, not a whole run as one "word", also
  // when a short Latin word comes first ("Robot 机械臂的…", Claude's review).
  const cut = (t: string) => `${t.replace(/[\s，。、；：！？,.;:!?]+$/u, "")}…`;
  const first = words.slice(0, n).join(" ");
  if (words.slice(0, n).some((w) => w.length > 20))
    return [...first].length > 16 || words.length > n
      ? cut([...first].slice(0, 16).join(""))
      : first;
  return words.length > n ? cut(first) : first;
}

export const fileList = defineCommand({
  name: "file list",
  feature: PIECE,
  summary:
    "Suggestions still waiting for an answer, and passages shown in other notes in the last 7 days",
  input: z.object({
    run: z
      .string()
      .regex(/^[0-9a-f]{12}$/)
      .optional()
      .describe("The run that showed them (the latest when not given)"),
  }),
  output: z.object({
    run: z.string().optional(),
    waiting: z.array(
      suggestion
        .pick({
          id: true,
          day: true,
          from: true,
          line: true,
          text: true,
          to: true,
          because: true,
          private: true,
          maybe: true,
          evidence: true,
        })
        .extend({ option: z.boolean() }),
    ),
    changed: z.number(),
    filed: z.array(
      z.object({
        change: z.number(),
        at: z.number(),
        days: z.array(z.string()),
        notes: z.array(z.string()),
        /** Of `notes`, the names that lead nowhere: the note is gone, or which it is is not known. */
        lost: z.array(z.string()).optional(),
        paragraphs: z.number(),
        /** A change of one paragraph: its first words, unless its day is private. */
        first: z.string().optional(),
        private: z.boolean(),
      }),
    ),
  }),
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    await ctx.options.settle?.();
    const d = await deps(ctx, [], { kept: true });
    const run = i.run ?? d.store.lastRun();
    const waiting: Array<{
      id: string;
      day: string;
      from: string;
      line: number;
      text: string;
      to: string;
      because: string;
      private: boolean;
      option: boolean;
      maybe?: true;
      evidence?: string;
    }> = [];
    let changed = 0;
    if (run !== undefined) {
      const shown = d.store.shownOf(run);
      // Each day as it is now: a showing whose passage or note changed is counted, not listed.
      const now: Array<{ s: Suggestion; hash: string }> = [];
      for (const day of new Set(shown.map((s) => s.day))) {
        const date = dayOfPath(day);
        if (!date) continue;
        const p = planFiling(d, {
          today: d.today,
          now: d.now,
          lookBack: LOOK_BACK_DAYS,
          day: date,
          allMaybes: true,
        });
        for (const x of p.offers) now.push({ s: x.s, hash: x.shown.passageHash });
      }
      for (const s of shown) {
        // As accept finds it: by its day, place and note, still at the words shown.
        const cur = now.find(
          (x) =>
            x.s.from === s.day &&
            x.s.pos === s.pos &&
            x.s.to === s.dest &&
            x.hash === s.passageHash,
        )?.s;
        if (!cur) {
          changed++;
          continue;
        }
        waiting.push({
          id: s.id,
          day: cur.day,
          from: cur.from,
          line: cur.line,
          text: cur.text,
          to: cur.to,
          because: cur.because,
          private: cur.private,
          option: s.option === true,
          ...(cur.maybe ? { maybe: true as const } : {}),
          ...(cur.evidence !== undefined ? { evidence: cur.evidence } : {}),
        });
      }
    }
    const privateDay = new Map<string, boolean>();
    const textOf = (day: string) => {
      const bytes = d.writer.read(day);
      return bytes == null ? null : bytes.toString("utf8");
    };
    const isPrivate = (day: string) => {
      let p = privateDay.get(day);
      if (p === undefined) {
        // Unknown counts as private: its words are never given.
        p = classifyNote(day, textOf(day), d.policy) !== "public";
        privateDay.set(day, p);
      }
      return p;
    };
    const filed = d.store.filings(ctx.now - 7 * 24 * 60 * 60 * 1000).map((f) => {
      const priv = f.days.some(isPrivate);
      const one = f.passages.length === 1 ? f.passages[0] : undefined;
      const first = one && !priv ? firstWords(textOf(one.day), one.passage) : undefined;
      const into = f.dests.map((x) => filedName(d, f.change, x));
      const lost = into.filter((x) => x.lost).map((x) => x.name);
      return {
        change: f.change,
        at: f.at,
        days: f.days,
        notes: into.map((x) => x.name),
        ...(lost.length ? { lost } : {}),
        paragraphs: f.passages.length,
        ...(first !== undefined ? { first } : {}),
        private: priv,
      };
    });
    return { ...(run !== undefined ? { run } : {}), waiting, changed, filed };
  },
  format: (o) => {
    const lines: string[] = [];
    for (const w of o.waiting)
      lines.push(
        `${w.id}  ${w.day} line ${w.line} → ${titleOf(w.to)}${w.option ? " (also)" : ""}: ${w.because}.`,
      );
    if (o.changed)
      lines.push(`${o.changed} changed since shown; pompom file run shows them as they are now.`);
    for (const f of o.filed)
      lines.push(
        `Filing ${f.change}: into ${f.notes.map(titleOf).join(", ")}; pompom file undo ${f.change} takes it out.`,
      );
    return lines.length
      ? lines.join("\n")
      : "Nothing waiting, and nothing filed in the last 7 days.";
  },
});

export const fileAccept = defineCommand({
  name: "file accept",
  feature: PIECE,
  summary: "Show passages in the notes suggested: one change, undone as one",
  input: z.object({
    ids: z
      .array(z.string().regex(/^[0-9a-f]{12}$/))
      .default([])
      .describe("The suggestions' ids"),
    all: z.boolean().default(false).describe("Every suggestion one run showed, and still the same"),
    run: z
      .string()
      .regex(/^[0-9a-f]{12}$/)
      .optional()
      .describe("With --all: the run that showed them (the latest when not given)"),
  }),
  output: filedOutput,
  positional: ["ids"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    if (!i.all && i.ids.length === 0)
      throw new PlainError("usage", "Name the suggestions to file, or file them --all.");
    await ctx.options.settle?.();
    const history = await ctx.historyReady();
    // Only the Maybes named have their verdicts worked out again; File all takes none.
    const records = filingStore(ctx);
    const maybeDays = i.all
      ? []
      : i.ids.flatMap((id) => {
          const x = records.shown(id);
          return x?.byMeaning ? [x.day] : [];
        });
    const d = await deps(ctx, maybeDays);
    const run = i.run ?? d.store.lastRun() ?? "";
    const pending = i.all ? d.store.allShown(run).length : i.ids.length;
    return fileNow(ctx, history, d, pending, i.all ? { run } : i.ids);
  },
  format: formatFiled,
});

/** File what was answered: a save point first, then one change, then one commit. */
async function fileNow(
  ctx: Context,
  history: Awaited<ReturnType<Context["historyReady"]>>,
  d: Awaited<ReturnType<typeof deps>>,
  pending: number,
  which: string[] | { run: string },
  chosen?: Chosen,
) {
  // A save point first, as before any larger change made for you (section 8).
  if (pending > 0) {
    const made = await history.savepoint(
      `Before filing ${pending} passage${pending === 1 ? "" : "s"} from your days`,
      AUTHOR,
    );
    if (!made)
      throw new PlainError("failed", "Nothing was echoed: a save point could not be made first.");
  }
  const r = acceptFiling(d, which, chosen);
  if (r.change !== undefined)
    await commit(
      ctx,
      [...new Set(r.filed.flatMap((f) => [f.from, f.to]))],
      echoedMessage(r.filed, chosen),
    );
  return { ...r, lapsed: r.lapsed.map((l) => ({ ...l, words: lapseWords(l.why) })) };
}

/**
 * A filing's save point message, in History's words: "Echoed", never "Filed", and never
 * "librarian" or "no model" (docs/history-props-plan.md, section 4 items 3 and 6).
 */
function echoedMessage(filed: Array<{ to: string }>, chosen: unknown): string {
  const n = filed.length;
  const notes = new Set(filed.map((f) => f.to)).size;
  const passages = `Echoed ${n} passage${n === 1 ? "" : "s"} from your days`;
  if (chosen) return `${passages} into the note you chose`;
  return `${passages} into ${notes} note${notes === 1 ? "" : "s"}, suggested by Pompom, accepted by you`;
}

function formatFiled(o: z.infer<typeof filedOutput>): string {
  return [
    filedWords(o as never),
    ...o.lapsed.map((l) => `${l.id} was not filed: ${l.words}.`),
    ...(o.change !== undefined ? [`pompom file undo ${o.change} takes it out again.`] : []),
  ].join("\n");
}

export const fileTo = defineCommand({
  name: "file to",
  feature: PIECE,
  summary: "Show a suggested passage in another note you name: one change, undone as one",
  input: z.object({
    id: z
      .string()
      .regex(/^[0-9a-f]{12}$/)
      .describe("The suggestion's id, as shown"),
    note: z.string().min(1).describe("The note to file it into, by name or path"),
  }),
  output: filedOutput,
  positional: ["id", "note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, i) {
    await ctx.options.settle?.();
    const history = await ctx.historyReady();
    const asked = filingStore(ctx).shown(i.id);
    const d = await deps(ctx, asked ? [asked.day] : []);
    const shown = d.store.shown(i.id);
    if (!shown) throw new PlainError("not_found", "That suggestion is not among those shown.");
    // A page gives the note's path: that note, or none, never another found by its name.
    const r = isPagePath(ctx, i.note)
      ? { status: "ok", to: findNote(ctx, i.note).path }
      : d.index.resolver().resolveTarget(i.note, shown.day, false);
    const to = r.status === "ok" ? r.to : undefined;
    if (!to) throw new PlainError("not_found", `There is no note called ${i.note}.`);
    const date = dayOfPath(shown.day) as string;
    const chosen = { from: shown.day, pos: shown.pos, to };
    // This passage into this note shown already on this card (the suggestion itself, an option,
    // or this same answer waiting on typing): that showing is what the user said yes to, so it is filed
    // as it stands and lapses as any other would, never shown again fresh.
    const before = d.store
      .shownOf(shown.run)
      .find((x) => x.day === shown.day && x.pos === shown.pos && x.dest === to);
    if (before) {
      // A Maybe named by its own note is answered as the Maybe shown, bound to its evidence.
      const out = await fileNow(
        ctx,
        history,
        d,
        1,
        [before.id],
        before.byMeaning ? undefined : chosen,
      );
      if (out.filed.length && before.id !== i.id) d.store.forget([i.id]);
      return out;
    }
    // The note as the user named it, offered for this passage now, and bound to the words the user saw.
    const p = planFiling(d, {
      today: d.today,
      now: d.now,
      lookBack: LOOK_BACK_DAYS,
      day: date,
      chosen,
    });
    const offer = p.offers.find((x) => x.s.pos === shown.pos && x.s.to === to);
    if (!offer)
      throw new PlainError(
        "refused",
        `${titleOf(to)} cannot take it: ${whyNot(d, shown.day, to)}.`,
      );
    if (offer.shown.passageHash !== shown.passageHash)
      return {
        filed: [],
        lapsed: [{ id: i.id, why: "changed" as const, words: lapseWords("changed") }],
        waiting: [],
      };
    const id = ownId(shown.run)(offer.s.id);
    d.store.show([{ ...offer.shown, id, run: shown.run, option: true }]);
    const out = await fileNow(ctx, history, d, 1, [id], chosen);
    // Filed elsewhere, the passage's other offers on this card are answered with it.
    if (out.filed.length && id !== i.id) d.store.forget([i.id]);
    return out;
  },
  format: formatFiled,
});

/** Why a note the user named cannot take a passage, in plain words. */
function whyNot(d: Awaited<ReturnType<typeof deps>>, day: string, to: string): string {
  if (/^Daily\//.test(to)) return "it is a daily note";
  const bytes = d.writer.read(to);
  if (!bytes) return "it could not be read";
  const text = bytes.toString("utf8");
  const verdict = receivers(d.index, () => parseNote(to, text).properties)(to);
  if (!verdict.ok)
    return "filing writes only into notes of yours, never the Guidelines or a capture in Inbox";
  if (d.index.privacyOf(day) !== "public" && verdict.privacy !== "private")
    return "the day is private and that note is not";
  if (text.normalize("NFC") !== text) return "its text is not in the form Pompom can tidy again";
  if (sectionOf(to, text).kind === "not ours")
    return "it has an Echoes from your daily notes section Pompom did not write";
  return "it already shows this passage";
}

export const fileUndo = defineCommand({
  name: "file undo",
  feature: PIECE,
  summary: "Undo showing passages in other notes, keeping everything written since",
  input: z.object({ change: z.number().int().positive().describe("The filing's change number") }),
  output: z.object({
    change: z.number().optional(),
    /** `copies`: another note with its id holds the entry too, and keeps it. */
    removed: z.array(
      z.object({ note: z.string(), entry: z.string(), copies: z.literal(true).optional() }),
    ),
    left: z.array(
      z.object({
        note: z.string(),
        entry: z.string(),
        /** Why, when it was not written around: the note has a copy with its id, or it is not there. */
        why: z.enum(["copies", "unsure", "gone"]).optional(),
      }),
    ),
    anchorsKept: z.array(z.string()),
    waiting: z.array(z.string()).optional(),
  }),
  positional: ["change"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { change }) {
    await ctx.options.settle?.();
    const d = await deps(ctx);
    const r = undoFiling(d, change);
    if (r.change !== undefined)
      await commit(
        ctx,
        [
          ...new Set([
            ...r.removed.map((x) => x.note),
            ...r.removed.map((x) => `${x.entry.split("#")[0]}.md`),
          ]),
        ],
        `Took out ${r.removed.length} echoed passage${r.removed.length === 1 ? "" : "s"}`,
      );
    return r;
  },
  format: (o) =>
    [
      o.waiting?.length
        ? `${o.waiting.map(titleOf).join(" and ")} ${o.waiting.length === 1 ? "has" : "have"} words not yet saved; undo again once saved.`
        : o.removed.length
          ? `Took ${o.removed.length} passage${o.removed.length === 1 ? "" : "s"} out again; your days are as they were.`
          : "Nothing was taken out.",
      ...o.removed
        .filter((r) => r.copies)
        .map((r) => `Taken out of ${r.note}; a copy of that note still holds it: ${r.entry}`),
      ...o.left.map((l) =>
        l.why === "gone"
          ? `Not in ${titleOf(l.note)} any more, so not taken out: ${l.entry}`
          : l.why === "copies"
            ? `Left in ${titleOf(l.note)}, as a copy of that note holds it too: ${l.entry}`
            : l.why === "unsure"
              ? `Left in ${titleOf(l.note)}, as it may not be the note it was filed into: ${l.entry}`
              : `Left in ${titleOf(l.note)}, as it was edited around: ${l.entry}`,
      ),
    ].join("\n"),
});

export const fileKeep = defineCommand({
  name: "file keep",
  feature: PIECE,
  summary: "Leave a passage only in its daily note: it is not suggested for that note again",
  input: z.object({
    id: z
      .string()
      .regex(/^[0-9a-f]{12}$/)
      .describe("The suggestion's id"),
    reason: z
      .enum(["belongs to the day", "not about it", "private", "later"])
      .default("belongs to the day")
      .describe("Why, in a word"),
  }),
  output: z.object({
    id: z.string(),
    kept: z.boolean(),
    /** Not kept, as it was echoed into that note since it was shown: the echo stands. */
    echoed: z.boolean().optional(),
  }),
  positional: ["id"],
  effects: READ,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { id, reason }) {
    const d = await deps(ctx);
    const shown = d.store.shown(id);
    if (!shown) throw new PlainError("not_found", "That suggestion is not among those shown.");
    const bytes = d.writer.read(shown.day);
    const passage = bytes
      ? passagesOf(parseNote(shown.day, bytes.toString("utf8")), bytes.toString("utf8")).passages[
          shown.pos
        ]
      : undefined;
    // One kept by an older Pompom, with no word of which note it was: that path may be another now.
    if (!passage || passage.hash !== shown.passageHash || !shown.destId) {
      d.store.forget([id]);
      return { id, kept: false };
    }
    // Echoed there from another window since this one was shown: the echo stands, with its Undo.
    // "Keep" from the older card changes nothing (12 December 2026).
    // The note by what it was when shown: renamed since, it is still that one.
    const dest = shown.destId;
    const kept = d.store.keep(
      {
        day: shown.day,
        passage: passageKey(passage),
        // A Maybe left here puts away every note meaning would offer it, until its words change
        // (docs/filing-meaning-plan.md, decision 5); any other, that one note.
        dest: shown.byMeaning ? BY_MEANING : dest,
        at: ctx.now,
        reason,
        shape: shapeOf(passage.text),
      },
      dest,
    );
    d.store.forget([id]);
    return kept ? { id, kept } : { id, kept, echoed: true };
  },
  format: (o) =>
    o.kept
      ? "Kept in the day."
      : o.echoed
        ? "It already echoes in that note, so nothing was changed. Undo takes it out."
        : "That passage changed; it will be suggested again as new.",
});

export const fileRenameSections = defineCommand({
  name: "file rename-sections",
  summary:
    'Give Pompom\'s own sections under an earlier name "Echoes from your daily notes", as one change',
  input: z.object({}),
  output: z.object({
    renamed: z.number(),
    /** How many notes were left as they were: renaming would have made them public. */
    left: z.number().optional(),
  }),
  effects: WRITE,
  clients: ["cli", "browser"],
  forAgents: "ask",
  needsVault: true,
  run(ctx) {
    const paths = [...new Set(OLD_SECTIONS.flatMap((n) => ctx.index().pathsWithHeading(n)))];
    let left = 0;
    const renamed = renameOldSections(paths, ctx.writer(), AUTHOR, ctx.options.typingIn, () => {
      left++;
    });
    return { renamed, ...(left ? { left } : {}) };
  },
  format: (o) =>
    [
      o.renamed ? `Renamed the section in ${o.renamed} notes.` : "",
      o.left ? `Left it in ${o.left}: renaming it would have made them public.` : "",
    ]
      .filter(Boolean)
      .join(" ") || "No section needs renaming.",
});

export const FILING_COMMANDS = [
  filePlan,
  fileRun,
  fileList,
  fileAccept,
  fileTo,
  fileKeep,
  fileUndo,
  fileRenameSections,
];
