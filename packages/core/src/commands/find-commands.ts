// Find and replace in one note from the terminal, Pompom's screens and agents
// (docs/find-replace-plan.md, 4.4). `note find` runs `scoped` for an audience that may not see
// private notes (the terminal without the Private grant, a guest without Private access): a note in
// Private or with a private tag is a note that is not there, its count and errors included, and a
// grant withdrawn while it ran is checked before anything is sent (privacy/egress.ts). `note
// replace` has no scoped form and no guest scope, so no connected agent can replace through Pompom
// and the terminal without the grant is refused.
import { z } from "zod";
import { type FoundInNote, findInNote } from "../find/in-note.ts";
import type { Match, Segment } from "../find/match.ts";
import { applyChanges, type NotReplaced, planReplace } from "../find/replace.ts";
import type { ScopedContext } from "../privacy/scope.ts";
import { sha256 } from "../write/records.ts";
import type { Context } from "./context.ts";
import { AUTHOR, fileFor, READ as READS, WRITE } from "./file-commands.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

const reasons: Record<NotReplaced, string> = {
  name: "A note's name: use Rename",
  tag: "A tag",
  across: "Across formatting",
  check: "Would change the note's formatting",
};
const base = {
  note: z.string().min(1).describe("A note's title, alias or path"),
  find: z.string().min(1).describe("The words to find; use --find=-x for words starting with -"),
  case: z.boolean().default(false).describe("Match case"),
  wholeWords: z.boolean().default(false).describe("Match whole words only (not for Chinese)"),
  pattern: z.boolean().default(false).describe("Find with a regular expression"),
};
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const matchOutput = z.object({
  n: z.number().int().min(1),
  line: z.number().int().min(1),
  before: z.string(),
  words: z.string(),
  after: z.string(),
  left: z.string().optional(),
});

/** Only notes: settings, attachments and other files are not found here (Codex review, 17 Nov). */
const isNote = (path: string) => path.toLowerCase().endsWith(".md");
const noNote = (note: string) => new CommandError("not_found", `No note called "${note}".`);

function read(ctx: Context, note: string) {
  const path = fileFor(ctx, note);
  if (!isNote(path)) throw noNote(note);
  const bytes = ctx.writer().read(path);
  if (!bytes) throw noNote(note);
  const text = bytes.toString("utf8");
  // Whether the words read are the file's bytes exactly: a note with bytes that are not UTF-8 would
  // have them changed by a replacement it never asked for, so it is found in but not replaced in.
  const exact = Buffer.from(text, "utf8").equals(bytes);
  return { path, text, hash: sha256(bytes), exact };
}
/** The note as this audience may see it: a hidden note is no note at all, as a missing one. */
function readScoped(sctx: ScopedContext, note: string) {
  const { path } = sctx.scope.findNote(note);
  if (!isNote(path)) throw noNote(note);
  const text = sctx.scope.noteText(path);
  if (text === undefined) throw noNote(note);
  return { path, text, hash: sha256(Buffer.from(text, "utf8")) };
}
/** Who asks, so a newer search cancels only the same caller's older one. */
const callerOf = (ctx: Context) =>
  ctx.options.guest ? `guest:${ctx.options.guest.id}` : (ctx.options.client ?? "cli");
async function findIn(
  snapshot: { text: string; hash: string },
  input: z.infer<z.ZodObject<typeof base>>,
  caller: string,
) {
  const result = found(await findInNote(snapshot.text, request(input, caller)));
  return { hash: snapshot.hash, count: result.found.length, matches: descriptions(result) };
}
function found(result: FoundInNote): Extract<FoundInNote, { found: unknown }> {
  if ("stopped" in result)
    throw new PlainError(
      "refused",
      result.stopped === "cancelled"
        ? "The search changed. Find again."
        : "This pattern finds too much",
    );
  if ("error" in result) throw new PlainError("refused", result.error);
  return result;
}

/** A source edge back into its segment's shown words; escapes and entities stay whole. */
function shownEdge(segment: Segment, pos: number, end: boolean): number {
  const c = segment.chunks;
  for (let i = 0; i < c.length; i += 4) {
    const shown = c[i] as number;
    const from = c[i + 1] as number;
    const to = c[i + 2] as number;
    if (end ? from < pos && pos <= to : from <= pos && pos < to) {
      if (c[i + 3] === 0) return shown + pos - from;
      return end ? (c[i + 4] ?? segment.text.length) : shown;
    }
  }
  return end ? segment.text.length : 0;
}

/** Walk ordered matches and segments together; context contains shown words, never Markdown. */
function descriptions(result: Extract<FoundInNote, { found: unknown }>) {
  let segmentIndex = 0;
  let line = 1;
  let nextLine = result.note.parsed.indexOf("\n");
  return result.found.map(({ match }: { match: Match }, i) => {
    while (nextLine >= 0 && nextLine < match.from) {
      line++;
      nextLine = result.note.parsed.indexOf("\n", nextLine + 1);
    }
    const segments = result.note.segments;
    while (segmentIndex + 1 < segments.length) {
      const next = segments[segmentIndex + 1] as Segment;
      if ((next.chunks[1] as number) > match.from) break;
      segmentIndex++;
    }
    const segment = segments[segmentIndex] as Segment;
    const from = shownEdge(segment, match.from, false);
    const to = shownEdge(segment, match.to, true);
    // Count shown code points, so the context never cuts an emoji in half.
    const oneLine = (text: string) => text.replace(/[\r\n]/g, " ");
    return {
      n: i + 1,
      line,
      before: oneLine(
        Array.from(segment.text.slice(Math.max(0, from - 82), from))
          .slice(-40)
          .join(""),
      ),
      words: oneLine(segment.text.slice(from, to)),
      after: oneLine(
        Array.from(segment.text.slice(to, to + 82))
          .slice(0, 40)
          .join(""),
      ),
      ...(match.left ? { left: reasons[match.left] } : {}),
    };
  });
}
const request = (input: z.infer<z.ZodObject<typeof base>>, caller: string) => ({
  find: input.find,
  matchCase: input.case,
  wholeWords: input.wholeWords,
  pattern: input.pattern,
  caller,
});

const noteFind = defineCommand({
  name: "note find",
  summary: "Find words in a note, with their places and the note's hash",
  input: z.object(base),
  output: z.object({ hash, count: z.number().int().min(0), matches: z.array(matchOutput) }),
  positional: ["note"],
  effects: READS,
  forAgents: "use",
  clients: ["cli", "browser"],
  guest: "read",
  guestScoped: true,
  needsVault: true,
  async run(ctx, input) {
    return findIn(read(ctx, input.note), input, callerOf(ctx));
  },
  async scoped(sctx, input) {
    const snapshot = readScoped(sctx, input.note);
    const out = await findIn(snapshot, input, sctx.caller ?? "scoped");
    // The search waits on a worker: the note may have changed, or become private, meanwhile. What
    // goes out is only what this audience may see now (Codex review, 17 November 2026).
    const unchanged = () => {
      if (sctx.scope.noteText(snapshot.path) !== snapshot.text)
        throw new PlainError("conflict", "The note changed while this ran. Try again.");
    };
    unchanged();
    // And again at the hand-over itself, under the grant lock, so a note made private between this
    // check and the answer going out is not sent (Codex recheck, 17 November 2026).
    sctx.beforeWrite?.(unchanged);
    return out;
  },
  format: (o) =>
    [
      `Found ${o.count}.`,
      ...o.matches.map(
        (m) =>
          `${m.n}. Line ${m.line}: ${m.before}[${m.words}]${m.after}${m.left ? ` (${m.left})` : ""}`,
      ),
      `Hash: ${o.hash}`,
    ].join("\n"),
});

const noteReplace = defineCommand({
  name: "note replace",
  summary: "Replace all matches in a note, or one found with its hash",
  input: z.object({
    ...base,
    with: z.string().describe("The replacement words; an empty value deletes the match"),
    nth: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("One match's number from note find; needs --hash"),
    hash: hash.optional().describe("The note's hash from note find"),
    all: z.boolean().default(false).describe("Replace all matches"),
    expectCount: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Refuse unless this many matches are found"),
  }),
  output: z.object({
    replaced: z.number().int().min(0),
    left: z.array(
      z.object({ n: z.number().int().min(1), line: z.number().int().min(1), reason: z.string() }),
    ),
    hash,
  }),
  positional: ["note"],
  effects: WRITE,
  feature: "find-replace",
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    if ((input.nth !== undefined) === input.all)
      throw new PlainError("usage", "Give either --nth with --hash, or --all.");
    if (input.nth !== undefined && input.hash === undefined)
      throw new PlainError("usage", "Give --hash from note find with --nth.");
    const snapshot = read(ctx, input.note);
    // First, so a hash from a scoped find (which hashes the words as read) is not a false conflict.
    if (!snapshot.exact)
      throw new PlainError(
        "refused",
        "This note has characters Pompom cannot read as text, so it replaces nothing in it.",
      );
    if (input.hash !== undefined && input.hash !== snapshot.hash)
      throw new PlainError("conflict", "The note changed since it was found. Find again.");
    const result = found(
      await findInNote(snapshot.text, request(input, callerOf(ctx)), input.with),
    );
    const count = result.found.length;
    if (input.expectCount !== undefined && input.expectCount !== count)
      throw new PlainError(
        "refused",
        `Expected ${input.expectCount} matches, but found ${count}. Find again.`,
      );
    if (input.nth !== undefined && input.nth > count)
      throw new PlainError("usage", `There is no match ${input.nth}; found ${count}.`);
    const only = input.nth === undefined ? undefined : input.nth - 1;
    const unreplaceable = only === undefined ? undefined : result.found[only]?.match.left;
    if (unreplaceable) throw new PlainError("refused", reasons[unreplaceable]);
    const plan = planReplace(result.note, result.found, only);
    if ("tooMuch" in plan) throw new PlainError("refused", "This pattern finds too much");
    const chosen = only === undefined ? undefined : plan.matches[only];
    if (chosen?.left) throw new PlainError("refused", reasons[chosen.left]);
    const lines = descriptions(result);
    const left = plan.matches.flatMap((m, i) =>
      m.left && (only === undefined || only === i)
        ? [{ n: i + 1, line: (lines[i] as { line: number }).line, reason: reasons[m.left] }]
        : [],
    );
    const content = applyChanges(snapshot.text, plan.changes);
    if (content === snapshot.text) return { replaced: 0, left, hash: snapshot.hash };
    const written = ctx.writer().write({
      path: snapshot.path,
      content,
      expected: snapshot.hash,
      author: AUTHOR,
      reason: "Replaced words",
      mayOpen: "typed",
    });
    return { replaced: plan.replaced, left, hash: written.hash };
  },
  format: (o) =>
    [
      `Replaced ${o.replaced}${o.left.length ? `; ${o.left.length} left` : ""}.`,
      ...o.left.map((m) => `${m.n}. Line ${m.line}: ${m.reason}`),
      `Hash: ${o.hash}`,
    ].join("\n"),
});

export const FIND_COMMANDS = [noteFind, noteReplace];
