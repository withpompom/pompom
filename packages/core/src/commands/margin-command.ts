// The living margin's facts for one note (docs/living-margin-plan.md): which blocks changed since
// the last checkpoint and who changed them, which headings and blocks other notes link to, the
// note's reminders, the text it pulls in from private notes, and, in a daily note, the passages
// other notes show by an embed ("Also in Gripper", docs/night-filing-plan.md section 6). Read only, and worked out on the
// note as it is saved, never per keystroke. The browser draws them beside the words.

import { basename } from "node:path";
import { z } from "zod";
import { filedFrom } from "../filing/covered.ts";
import { nightFilingOn } from "../filing/feature.ts";
import { type DiffBlock, diffNotes, propertiesOf } from "../history/diff.ts";
import { findHeading } from "../links/heading-path.ts";
import { parseNote } from "../markdown/parse.ts";
import { macZone, remindersIn } from "../tasks/reminders.ts";
import { dayOfPath } from "../tasks/tasks.ts";
import { sha256 } from "../write/records.ts";
import { WriteConflict } from "../write/writer.ts";
import type { Context } from "./context.ts";
import { AUTHOR, fileFor, WRITE } from "./file-commands.ts";
import { madePublicRefusal, putBackRefusal, replaceLines } from "./history-commands.ts";
import {
  blocksNow,
  isAgentName,
  openBefore,
  openRun,
  runsIn,
  standingOf,
  versionAt,
  type Was,
  wasOf,
} from "./margin-runs.ts";
import {
  claimedProperties,
  propertiesBack,
  propertiesEdit,
  propertiesRefusal,
  recordedAt,
  settingsAt,
} from "./property-put-back.ts";

/** A note's text as it is now, or undefined if it cannot be read. */
function readText(ctx: Context, path: string): string | undefined {
  try {
    return ctx.vault().read(path);
  } catch {
    return undefined;
  }
}

import { CommandError, defineCommand } from "./registry.ts";

/** Who changed a block: you, another app, or an agent (any other name an author carries). */
export type ChangedBy = "you" | "another app" | "agent" | "unknown";

/** Notes bigger than this are not compared block by block for the margin. */
const LARGEST = 400_000;
/** How many steps of a note's story are read to tell who wrote each changed block. */
const STEPS = 8;
/** Steps of a note's story bigger than this are not compared to tell who wrote what. */
const CLAIMED = 100_000;
/** How many checkpoint steps' answers are kept between asks. */
const CACHED = 300;
/** How many runs of an agent's saves, older than the checkpoint compared with, are looked at. */
const RUNS = 20;
/** Who wrote what in one checkpoint step, kept per (commit before, commit, path, author). */
const stepClaims = new Map<string, [string, string][] | null>();
/** The most characters compared in one ask to find what older runs left; what is kept costs none. */
const COMPARED = 2_500_000;

/** The most work (characters looked through, plus places found) spent on one version's blocks. */
const WORK = 4_000_000;

/**
 * A block's words and which time they occur in the note so far: the same words twice are two
 * blocks. Worked out once per version: each distinct text is searched for once, and a block's
 * count is found among those places. Past the work budget a key is `null`: not known.
 */
export class Occurrences {
  readonly #text: string;
  readonly #offsets: number[];
  readonly #found = new Map<string, number[]>();
  #left = WORK;
  constructor(text: string) {
    this.#text = text;
    this.#offsets = [0];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
      this.#offsets.push(i + 1);
  }
  key(b: DiffBlock): string | null {
    // Out of budget: nothing more is searched, for this or any later block.
    if (this.#left <= 0) return null;
    const end = this.#offsets[b.lines.from - 1] ?? 0;
    let n = 0;
    if (b.text) {
      let at = this.#found.get(b.text);
      if (!at) {
        at = [];
        this.#left -= this.#text.length;
        for (
          let i = this.#text.indexOf(b.text);
          i >= 0 && this.#left > 0;
          i = this.#text.indexOf(b.text, i + 1)
        ) {
          at.push(i);
          this.#left--;
        }
        if (this.#left <= 0) return null;
        this.#found.set(b.text, at);
      }
      // How many places come before the block: a binary search among the sorted places.
      let lo = 0;
      let hi = at.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((at[mid] as number) < end) lo = mid + 1;
        else hi = mid;
      }
      n = lo;
    }
    return `${n}\u0000${b.text}`;
  }
}
/**
 * Why a put-back would not be exact: a put-back rewrites the whole note from text, so both the
 * note and the checkpoint must be valid UTF-8, or other bytes would turn into replacement marks.
 */
function notText(now: Buffer, was: Buffer | null): string | undefined {
  const exact = (b: Buffer) => Buffer.from(b.toString("utf8"), "utf8").equals(b);
  return exact(now) && (was === null || exact(was))
    ? undefined
    : "This note, or its earlier version, is not plain text that can be put back exactly.";
}
const NOTES_LISTED = 8;
/** Distinct anchors, and reminders, the margin looks at for one note. */
const ANCHORS = 500;
/** Embeds of a daily note's passages read for its "Also in" marks. */
const SHOWN_IN = 2000;
const REMINDERS = 200;

const byOf = (author: string): ChangedBy =>
  author.toLowerCase() === "you" || author.toLowerCase() === "pompom"
    ? "you"
    : author.toLowerCase() === "another app"
      ? "another app"
      : "agent";

/** The first line of a block's own words: the blocks of a diff own the blank lines before them. */
function contentLine(b: DiffBlock): number {
  const lead = b.text.match(/^(?:[ \t]*\r?\n)*/)?.[0].split("\n").length ?? 1;
  return b.lines.from + Math.min(lead - 1, b.lines.to - b.lines.from);
}

/** What a put-back would write in a block's place, as a hash: nothing, for one it takes out. */
const backOf = (words: string) => sha256(Buffer.from(words, "utf8"));
const TOO_SOON =
  "The newest saves of this note are not in its history yet, so your own words could be lost. Try again in a few minutes.";

/** What a margin says of a block that changed, whoever changed it. */
function standing(
  after: DiffBlock,
  was: Was,
  /** The Private rule's reason: nothing is said of it where no words would come back. */
  hidden: string | undefined,
  /** A reason that holds for a block taken out too. */
  unsure: string | undefined,
) {
  const refused = unsure ?? (was.before !== null ? hidden : undefined);
  return {
    line: contentLine(after),
    lines: after.lines,
    ...was,
    after: after.text,
    ...(was.kind === "moved" || (was.kind !== "added" && was.before === null)
      ? {}
      : { back: backOf(was.before ?? "") }),
    ...(refused ? { refused } : {}),
  };
}

/** Whether a put-back of `insert` would take words someone saved before the agent's, not in history yet. */
const tooSoon = (found: ReturnType<typeof openBefore>, after: DiffBlock, insert: string) =>
  found === "all" || [...(found.get(after.text) ?? [])].some((words) => words !== insert);
/** An older change whose words stood twice in the note since: whose each is cannot be sure. */
const TWICE =
  "The same words have stood elsewhere in this note since, so Pompom cannot be sure which are whose. Change them by hand.";
const UNSURE = { twice: TWICE, soon: TOO_SOON };

const change = z.object({
  /** The line (from 1) the block's words start on, in the note as saved. */
  line: z.number(),
  /** The lines the block owns, blank lines before it included: what a put-back replaces. */
  lines: z.object({ from: z.number(), to: z.number() }),
  kind: z.enum(["added", "changed", "moved"]),
  by: z.enum(["you", "another app", "agent", "unknown"]),
  /** The author's name when it is an agent. */
  name: z.string().optional(),
  /** The block as it was at the checkpoint, for a put-back; left out when it is long. */
  before: z.string().nullable(),
  /** The block as saved now, so a put-back is only made over the same words. */
  after: z.string(),
  /** What a put-back of it writes, as a hash: given with it, nothing else is ever written. */
  back: z.string().optional(),
  /** Why it may not be put back (the Private rule), in plain words; left out when it may. */
  refused: z.string().optional(),
  /** For a change not yours: the same for as long as it stands, so a screen can keep what was seen. */
  id: z.string().optional(),
  /** The checkpoint this change is compared with, when it is an older one than the note's. */
  from: z
    .object({
      commit: z.string(),
      at: z.number(),
      /** The end of that agent's saves: their last checkpoint, or "open:" and a number for saves not in one yet. */
      until: z.string(),
    })
    .optional(),
});

/**
 * A change's id: whose it is, its words, the checkpoint that agent's saves started from (so the same
 * words written again after a change of the user's are a new change), and which block with those words.
 */
const changeId = (author: string | null, text: string, start: string, twin: string) =>
  sha256(Buffer.from(`${author ?? ""}\u0000${start}\u0000${twin}\u0000${text}`, "utf8")).slice(
    0,
    20,
  );

/** A property an agent changed that is still as it left it (docs/props-agent-line-plan.md). */
const propertyChange = z.object({
  field: z.string(),
  kind: z.enum(["added", "changed", "removed"]),
  by: z.literal("agent"),
  /** The first agent's name; `names` has every agent whose change Undo takes back. */
  name: z.string(),
  names: z.array(z.string()),
  /** The value Undo gives back; null when Undo takes the field out. */
  before: z.unknown(),
  /** The field's value now; null when it is gone. */
  after: z.unknown(),
  /** A list: the values the agents added, and took out, that Undo takes back. */
  added: z.array(z.unknown()).optional(),
  removed: z.array(z.unknown()).optional(),
});

const shownIn = z.object({
  path: z.string(),
  title: z.string(),
  private: z.boolean(),
  /** The line of the entry in that note. */
  at: z.number(),
});

export const margin = defineCommand({
  name: "margin",
  summary: "What shows beside a note's blocks: changes, links here, reminders, private text",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    since: z
      .string()
      .optional()
      .describe(
        "A checkpoint's id to compare with; by default the last one before an unseen agent",
      ),
    seen: z
      .string()
      .optional()
      .describe("An agent's changes up to this checkpoint have been seen: not marked"),
    unseen: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Also agents' changes since this time (in milliseconds) that nobody has looked at, whatever was saved after them",
      ),
    seenProperties: z
      .string()
      .optional()
      .describe("An agent's property changes up to this checkpoint have been seen: not listed"),
  }),
  output: z.object({
    path: z.string(),
    /** The hash of the note as read: marks belong to exactly this text. */
    base: z.string(),
    /** The checkpoint the changes are compared with, and when it was made. */
    checkpoint: z.object({ commit: z.string(), at: z.number() }).nullable(),
    /** The newest checkpoint of the note: an agent's changes up to it count as seen once looked at. */
    tip: z.string().nullable(),
    changes: z.array(change),
    /** Older changes of agents' are still to be compared: asked again, the margin has more of them. */
    more: z.boolean().optional(),
    /** The agents' property changes since the checkpoint still standing, field by field. */
    properties: z.array(propertyChange),
    /** Why the properties' Undo may not be done (the Private rule), in plain words. */
    propertiesRefused: z.string().optional(),
    linksHere: z.array(
      z.object({
        line: z.number(),
        count: z.number(),
        notes: z.array(z.object({ path: z.string(), title: z.string(), private: z.boolean() })),
      }),
    ),
    reminders: z.array(
      z.object({
        line: z.number(),
        time: z.string(),
        due: z.number(),
        /** Its time has passed and it has not been answered. */
        late: z.boolean(),
        /** It has been answered, so it is never late. */
        answered: z.boolean(),
      }),
    ),
    /** Lines that pull in text from a private note, in a note that is not private itself. */
    privateEmbeds: z.array(z.object({ line: z.number(), from: z.string() })),
    /**
     * In a daily note, its passages that other notes show by an embed, as night filing files
     * them: "Also in Gripper". Each note with the line of its entry, to open it there.
     */
    filed: z.array(
      z.object({
        line: z.number(),
        notes: z.array(shownIn),
      }),
    ),
  }),
  positional: ["note"],
  effects: { vault: "read", cache: "read" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, since, seen, unseen, seenProperties }) {
    const path = fileFor(ctx, note);
    const writer = ctx.writer();
    // One bounded read of the file as it is: too big to read here at all means no marks, and a
    // base no text matches.
    const bytes = writer.readWithin(path, LARGEST);
    if (bytes === null) throw new CommandError("not_found", `${path} is no longer there.`);
    if (bytes === "big")
      return {
        path,
        base: "too-big",
        checkpoint: null,
        tip: null,
        changes: [],
        properties: [],
        linksHere: [],
        reminders: [],
        privateEmbeds: [],
        filed: [],
      };
    const text = bytes.toString("utf8");
    const base = sha256(bytes);
    const idx = ctx.index();
    // The note's structure is only read when something needs it (a link landing, an embed): on a
    // note of many thousands of blocks, reading it is the slowest step.
    let structure: ReturnType<typeof parseNote> | undefined;
    const parsed = () => {
      structure ??= parseNote(path, text);
      return structure;
    };

    // The checkpoint to compare with: the one asked for, or the last one before any agent's
    // changes that have not been seen, so those show until looked at.
    const log = await ctx.history().log(path, 200);
    /** The agents' changes seen already: up to this place in the log (-1: none, or not in it). */
    const placeOf = (commit: string | undefined) =>
      commit ? log.findIndex((l) => l.commit.startsWith(commit)) : -1;
    const seenAt = placeOf(seen);
    /** The last checkpoint before any agent's changes not seen, where those up to `at` are. */
    const beforeAgents = (at: number) => {
      let i = 0;
      while (i < log.length && (at < 0 || i < at) && isAgentName(log[i]?.author ?? "")) i++;
      return log[i] ?? log[log.length - 1];
    };
    /** The checkpoint an author's saves in a row, up to the one at `i`, started from. */
    const startOf = (i: number, author: string) => {
      let j = i + 1;
      while (j < log.length && j !== seenAt && log[j]?.author === author) j++;
      return log[j]?.commit ?? "";
    };
    /** Who wrote what between two versions, by each block's words and place among the same words. */
    const claim = (
      before: string | "big",
      after: string | "big",
      author: string,
    ): [string, string][] | null => {
      if (before === "big" || after === "big") return null;
      if (before.length > CLAIMED || after.length > CLAIMED) return null;
      const places = new Occurrences(after);
      const out: [string, string][] = [];
      const step = diffNotes(before, after);
      for (const b of step.blocks)
        if (b.type === "added" || b.type === "changed") {
          const k = places.key(b.after);
          if (k === null) return null;
          out.push([k, author]);
        }
      return out;
    };
    /** The same between two checkpoints, worked out once. */
    const claimBetween = async (prev: string, commit: string, author: string) => {
      const id = `${prev}:${commit}:${path}:${author}`;
      let claims = stepClaims.get(id);
      if (claims === undefined) {
        const a = await ctx.history().showWithin(prev, path, CLAIMED);
        const b = await ctx.history().showWithin(commit, path, CLAIMED);
        claims =
          a !== "big" && b !== "big"
            ? claim(a?.toString("utf8") ?? "", b?.toString("utf8") ?? "", author)
            : null;
        stepClaims.set(id, claims);
        if (stepClaims.size > CACHED) stepClaims.delete(stepClaims.keys().next().value as string);
      }
      return claims;
    };
    let from = since ? log.find((l) => l.commit.startsWith(since)) : undefined;
    // A checkpoint pinned further back than the log reaches falls back to the usual one.
    from ??= beforeAgents(seenAt);

    /** Why words of a version may not come back into the note as it is now. */
    const refusedFrom = (v: Awaited<ReturnType<typeof versionAt>>) =>
      v.bytes === "big"
        ? "Its earlier version is too large to put back from."
        : (notText(bytes, v.bytes) ??
          putBackRefusal(ctx, path, bytes, v.bytes, v.settings, v.recorded));
    const changes: z.infer<typeof change>[] = [];
    const properties: z.infer<typeof propertyChange>[] = [];
    let propertiesRefused: string | undefined;
    /** The checkpoint whose step gave a change its agent, by the change's first line. */
    const byStep = new Map<number, string>();
    const times = new Map<string, number>();
    // The checkpoint's text, read only up to the limit: a bigger one is not compared.
    const fromBytes = from ? await ctx.history().showWithin(from.commit, path, CLAIMED * 4) : null;
    if (from && fromBytes !== "big") {
      const was = fromBytes?.toString("utf8") ?? "";
      const d = diffNotes(was, text);
      // Who wrote what: each step of the note's story since then names its author, matched to the
      // block it left by its words and its place among blocks with the same words. What no step
      // claims was written by you, unless a step was left unread: then it is not known.
      const owners = new Map<string, { author: string; start: string; step: string | undefined }>();
      let unknown = false;
      const steps = log.slice(0, log.indexOf(from)).reverse();
      // The steps nearest the checkpoint are read; the rest only count when someone else wrote them.
      const newer = steps.slice(0, STEPS);
      if (steps.slice(STEPS).some((c) => byOf(c.author) !== "you")) unknown = true;
      // Saves not yet in a checkpoint, oldest first: each row holds the text before its save. Only
      // the rows read are fetched; a separate question asks whether a later one is not yours.
      const records = writer.records;
      const { rows: open, othersAfter, more } = records.openVersions(path, STEPS);
      if (othersAfter) unknown = true;
      /** A saved version's text, "big" when over the limit, null when the note was not there. */
      const saved = (v: { id: number; hash: string | null }) =>
        v.hash ? records.contentWithin(v.id, CLAIMED) : null;
      const textOf = (b: Buffer | null | "big") => (b === "big" ? b : (b?.toString("utf8") ?? ""));
      const take = (claims: [string, string][] | null, at: number, writer: string) => {
        if (!claims) unknown = true;
        else
          for (const [k, author] of claims)
            owners.set(k, { author, start: startOf(at, writer), step: log[at]?.commit });
      };
      // Checkpoints by another author: the change from the checkpoint before to that one.
      const commits = [from, ...newer];
      for (let i = 1; i < commits.length; i++) {
        const c = commits[i];
        if (!c || byOf(c.author) === "you") continue;
        const prev = (commits[i - 1] as { commit: string }).commit;
        take(await claimBetween(prev, c.commit, c.author), log.indexOf(c), c.author);
      }
      for (let i = 0; i < open.length; i++) {
        const v = open[i];
        if (!v || byOf(v.author) === "you") continue;
        const before = textOf(saved(v));
        const next = open[i + 1];
        // The last read save is followed by the unread ones, so its result is not known.
        const after = next ? textOf(saved(next)) : more ? null : text;
        if (after === null) unknown = true;
        else take(claim(before, after, v.author), -1, v.author);
      }
      const places = new Occurrences(text);
      // The Private rule for a put-back: the same check the put-back makes.
      const refused = refusedFrom(await versionAt(ctx, path, from.commit));
      const found = openBefore(ctx, path, text);
      for (const b of d.blocks) {
        if (b.type !== "added" && b.type !== "changed" && b.type !== "moved") continue;
        const after = b.after;
        const key = places.key(after);
        const owner = key === null ? undefined : owners.get(key);
        const author = owner?.author ?? (unknown || key === null ? null : "you");
        const by = author === null ? "unknown" : byOf(author);
        const start = owner?.start ?? "";
        const same = `${author}\u0000${start}\u0000${after.text}`;
        const nth = times.get(same) ?? 0;
        times.set(same, nth + 1);
        if (by === "agent" && owner?.step) byStep.set(after.lines.from, owner.step);
        changes.push({
          ...standing(
            after,
            wasOf(b),
            refused,
            tooSoon(found, after, b.type === "added" ? "" : b.before.text) ? TOO_SOON : undefined,
          ),
          by,
          ...(by === "agent" ? { name: author as string } : {}),
          ...(by === "agent" || by === "unknown"
            ? { id: changeId(author, after.text, start, nth ? `${nth}` : "") }
            : {}),
        });
      }
      // The agents' property changes, from every step since the checkpoint (property-put-back.ts):
      // the same reading the put-back makes, so the line and its Undo never disagree.
      const claims = await claimedProperties(ctx, path, from, log, text);
      // Those looked at are not listed again; the rest say the whole of what their Undo takes back.
      const unseenFrom = seenProperties && !since ? beforeAgents(placeOf(seenProperties)) : from;
      const listed =
        unseenFrom && unseenFrom !== from
          ? new Set((await claimedProperties(ctx, path, unseenFrom, log, text)).map((c) => c.field))
          : undefined;
      for (const c of claims.filter((c) => !listed || listed.has(c.field)))
        properties.push({
          field: c.field,
          kind: c.kind,
          by: "agent",
          name: c.agents[0] as string,
          names: c.agents,
          before: Object.hasOwn(c, "back") ? c.back : null,
          after: Object.hasOwn(c, "now") ? c.now : null,
          ...(c.added ? { added: c.added } : {}),
          ...(c.removed ? { removed: c.removed } : {}),
        });
      if (claims.length) {
        try {
          propertiesRefused =
            notText(bytes, fromBytes) ??
            (await propertiesRefusal(ctx, path, text, propertiesBack(text, was, claims), claims));
        } catch (error) {
          if (!(error instanceof CommandError)) throw error;
          propertiesRefused = error.message;
        }
      }
    }

    // The agents' changes nobody has looked at, however far back: saves of the user's, Pompom's own and
    // another app's do not hide them (17 December 2026). Each is compared with the checkpoint before
    // that agent's saves, so a put-back takes back only them, never words of the user's from before
    // or after. The newest first: the last to write a block has it.
    let more = false;
    if (unseen !== undefined && from) {
      const blocks = blocksNow(text);
      const taken = new Set<number>();
      const compared = new Set<string>();
      const stands: z.infer<typeof change>[] = [];
      let read = 0;
      for (const run of runsIn(log, openRun(ctx, path, text), unseen, seenAt, RUNS)) {
        if (read > COMPARED) {
          more = true;
          break;
        }
        // Each takes a moment on a long note: a save or a page never waits for them all.
        await new Promise((r) => setImmediate(r));
        const got = await standingOf(ctx, path, text, log, run, blocks);
        if (!got) continue;
        read += got.read;
        for (const c of run.commits) compared.add(c);
        const mine = got.standing.filter((s) => !taken.has(s.after.lines.from));
        if (!mine.length) continue;
        const refused = refusedFrom(await versionAt(ctx, path, run.prev.commit));
        for (const { after, was, twin, unsure } of mine) {
          taken.add(after.lines.from);
          stands.push({
            ...standing(after, was, refused, unsure && UNSURE[unsure]),
            by: "agent",
            name: run.author,
            id: changeId(run.author, after.text, run.prev.commit, twin),
            from: { ...run.prev, until: run.until },
          });
        }
      }
      // What was worked out since the checkpoint alone gives way: the same block, and one taken for
      // an agent's by its words when the agent's own is elsewhere.
      const looked = new Set(seenAt < 0 ? [] : log.slice(seenAt).map((l) => l.commit));
      const rest = changes
        .filter((c) => !taken.has(c.lines.from))
        // Looked at before ids were kept, by the checkpoint up to which all was.
        .filter((c) => c.by !== "agent" || !looked.has(byStep.get(c.lines.from) ?? ""))
        .map((c) => {
          const step = byStep.get(c.lines.from);
          if (!step || !compared.has(step)) return c;
          const { name: _name, id: _id, ...own } = c;
          return { ...own, by: "you" as const };
        });
      changes.splice(0, changes.length, ...rest, ...stands);
      changes.sort((a, b) => a.line - b.line);
    }

    // Links to a heading or a block of this note, from other notes, by the line they land on.
    const landing = (anchor: string): number | undefined => {
      if (anchor.startsWith("^")) {
        const id = anchor.slice(1);
        return parsed().paragraphs.find((p) => p.blockId === id)?.line;
      }
      const { headings } = parsed();
      const i = findHeading(headings, anchor);
      return i < 0 ? undefined : headings[i]?.line;
    };

    // In a daily note, its passages night filing shows in other notes: an embed inside the "From
    // your days" section a note records it owns. Told by an "Also in" mark, and not counted again
    // among the links here; an embed of a passage made by hand elsewhere stays a link here.
    // Pompom's own screens only (the command has no other client), so a private note is named,
    // marked private.
    const filed: { line: number; notes: z.infer<typeof shownIn>[] }[] = [];
    /** The filing embeds, as `path\nline`, left out of the links here. */
    const filedAt: string[] = [];
    if (nightFilingOn(ctx) && dayOfPath(path) !== undefined) {
      for (const b of filedFrom(idx, (p) => readText(ctx, p), path, SHOWN_IN)) {
        // One entry per note: the first, where it opens.
        const notes: z.infer<typeof shownIn>[] = [];
        for (const e of b.embeds) {
          filedAt.push(`${e.path}\n${e.at}`);
          if (!notes.some((n) => n.path === e.path)) notes.push(e);
        }
        filed.push({ line: b.lines[0], notes: notes.slice(0, NOTES_LISTED) });
      }
    }
    const notShown = filedAt.length
      ? ` and (n.path || char(10) || l.line) not in (${filedAt.map(() => "?").join(",")})`
      : "";

    // Bounded: the distinct anchors looked at, and the notes named for each line, are limited, and
    // the counts come from the index, never from reading every incoming link.
    const anchors = idx.db
      .prepare(
        `select distinct l.anchor from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok' and l.anchor is not null and l.anchor != '' and n.path != ?${notShown} order by l.anchor limit ?`,
      )
      .all(path, path, ...filedAt, ANCHORS) as { anchor: string }[];
    const onLine = new Map<number, string[]>();
    for (const { anchor } of anchors) {
      const line = landing(anchor);
      if (line !== undefined) onLine.set(line, [...(onLine.get(line) ?? []), anchor]);
    }
    const linksHere: {
      line: number;
      count: number;
      notes: { path: string; title: string; icon?: string | null; private: boolean }[];
    }[] = [];
    for (const [line, names] of [...onLine].sort((x, y) => x[0] - y[0])) {
      const where = `from links l join notes n on n.id = l.src where l.dest = ? and l.status = 'ok' and l.anchor in (${names.map(() => "?").join(",")}) and n.path != ?${notShown}`;
      const args = [path, ...names, path, ...filedAt];
      const { c } = idx.db.prepare(`select count(distinct n.path) c ${where}`).get(...args) as {
        c: number;
      };
      const notes = idx.db
        .prepare(
          `select distinct n.path, n.title, n.icon, n.private ${where} order by n.path limit ${NOTES_LISTED}`,
        )
        .all(...args) as { path: string; title: string; icon: string | null; private: number }[];
      linksHere.push({
        line,
        count: c,
        notes: notes.map((n) => ({
          path: n.path,
          title: n.title,
          ...(n.icon ? { icon: n.icon } : {}),
          private: n.private !== 0,
        })),
      });
    }

    // Reminders: open tasks with a day and a time; late once the time has passed unanswered. Only
    // the first few are shown, and only their states are read.
    const now = ctx.now ?? Date.now();
    // A reminder is an open task, so a note with no open checkbox is not read for them.
    const found = (
      /\[[ \t]\]/.test(text) ? (remindersIn(ctx.vault(), idx, path, macZone()) ?? []) : []
    ).slice(0, REMINDERS);
    const states = writer.records.reminderStatesFor(found.map((r) => r.key));
    const reminders = found.map((r) => {
      const state = states.get(r.key)?.state;
      return {
        line: r.task.line,
        // The time it rings: a notice's own, never its task's (an undated task has none).
        time: r.at.time,
        due: r.due,
        late: r.due < now && state !== "answered",
        answered: state === "answered",
      };
    });

    // Text from a private note pulled into a note that is not private itself.
    const privateEmbeds: { line: number; from: string }[] = [];
    if (text.includes("![") && idx.privacyOf(path) === "public") {
      for (const l of parsed().links) {
        if (!l.embed || l.source === "property") continue;
        const to = idx.resolver().resolve(l, path).to;
        if (to && /\.md$/i.test(to) && idx.privacyOf(to) !== "public")
          privateEmbeds.push({ line: l.line, from: to });
      }
    }

    return {
      path,
      base,
      checkpoint: from ? { commit: from.commit, at: from.at } : null,
      tip: log[0]?.commit ?? null,
      changes,
      ...(more ? { more } : {}),
      properties,
      ...(propertiesRefused ? { propertiesRefused } : {}),
      linksHere,
      reminders,
      privateEmbeds,
      filed,
    };
  },
  format: (o) =>
    [
      `${o.path}: ${o.changes.length} changed block${o.changes.length === 1 ? "" : "s"}${o.checkpoint ? ` since ${o.checkpoint.commit.slice(0, 7)}` : ""}`,
      ...o.changes.map((c) => `  line ${c.line}: ${c.kind} by ${c.name ?? c.by}`),
      ...o.properties.map((p) => `  property ${p.field}: ${p.kind} by ${p.name ?? p.by}`),
      ...o.linksHere.map(
        (l) => `  line ${l.line}: ${l.count} note${l.count === 1 ? "" : "s"} link here`,
      ),
      ...o.reminders.map(
        (r) => `  line ${r.line}: reminder at ${r.time}${r.late ? " (late)" : ""}`,
      ),
      ...o.privateEmbeds.map((e) => `  line ${e.line}: shows private text from ${e.from}`),
      ...o.filed.map((f) => `  line ${f.line}: also in ${f.notes.map((n) => n.title).join(", ")}`),
    ].join("\n"),
});

const BLOCK = /^(\d+)-(\d+)$/;

export const marginPutBack = defineCommand({
  name: "margin put-back",
  summary:
    "Put one changed block of a note back as it was before your recent changes, or take an added one out",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    block: z
      .string()
      .regex(BLOCK)
      .describe("The block's lines as the margin gave them, from-to (for example 5-7)"),
    base: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe("The base the margin gave. Refused if the note changed since"),
    since: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .describe("The checkpoint the margin compared with"),
    until: z
      .string()
      .regex(/^(?:[0-9a-f]{40}|open:\d+)$/)
      .optional()
      .describe("The end of the agent's saves the change came from, as the margin gave it"),
    back: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional()
      .describe(
        "The change's `back` as the margin gave it. Refused if anything else would be written",
      ),
  }),
  output: z.object({
    path: z.string(),
    /** The note's hash after the change. */
    base: z.string(),
    /** The note as written, for the editor to show. */
    text: z.string(),
  }),
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, block, base, since, until, back }) {
    const path = fileFor(ctx, note);
    const w = ctx.writer();
    // Read here, through the safe-write path and within the limit: never text sent by a screen.
    const bytes = w.readWithin(path, LARGEST);
    if (bytes === null) throw new CommandError("not_found", `${path} is no longer there.`);
    if (bytes === "big")
      throw new CommandError("refused", "This note is too big to put a block back.");
    const expected = sha256(bytes);
    if (expected !== base)
      throw new CommandError("conflict", `${path} changed since the margin looked. Look again.`);
    const text = bytes.toString("utf8");
    const was = await ctx.history().showWithin(since, path, CLAIMED * 4);
    if (was === "big")
      throw new CommandError(
        "refused",
        "That saved version is too large to put a block back from.",
      );
    const unexact = notText(bytes, was);
    if (unexact) throw new CommandError("refused", unexact);
    const [, a, z] = BLOCK.exec(block) as RegExpExecArray;
    const there = (b: DiffBlock) => b.lines.from === Number(a) && b.lines.to === Number(z);
    const gone = () => new CommandError("not_found", "That block has not changed since then.");
    let lines: { from: number; to: number };
    let insert: string;
    let added: boolean;
    if (until) {
      // An agent's change from further back: worked out again exactly as the margin did for its
      // card, so what is written is what the card says.
      const log = await ctx.history().log(path, 200);
      const run = { prev: { commit: since, at: 0 }, until };
      const got = await standingOf(ctx, path, text, log, run, blocksNow(text));
      const hit = got?.standing.find((s) => there(s.after));
      if (!hit) throw gone();
      if (hit.unsure) throw new CommandError("refused", UNSURE[hit.unsure]);
      added = hit.was.kind === "added";
      if (!added && hit.was.before === null)
        throw new CommandError("refused", "That block is too long to put back from here.");
      insert = hit.was.before ?? "";
      lines = hit.after.lines;
    } else {
      const d = diffNotes(was?.toString("utf8") ?? "", text);
      const hit = d.blocks.find(
        (b) => (b.type === "added" || b.type === "changed") && there(b.after),
      );
      if (!hit || (hit.type !== "added" && hit.type !== "changed")) throw gone();
      added = hit.type === "added";
      insert = hit.type === "added" ? "" : hit.before.text;
      lines = hit.after.lines;
      if (tooSoon(openBefore(ctx, path, text), hit.after, insert))
        throw new CommandError("refused", TOO_SOON);
    }
    // Only what the card said is ever written, whatever was saved or checkpointed since it was drawn.
    if (back !== undefined && back !== backOf(insert))
      throw new CommandError("conflict", `${path} changed since the margin looked. Look again.`);
    const next = replaceLines(text, lines.from, lines.to, insert);
    // The Private rule, on the note as it would be after: the words as they stood then, and the note
    // never made public by it.
    const after = Buffer.from(next, "utf8");
    const refusal =
      (insert === ""
        ? undefined
        : putBackRefusal(
            ctx,
            path,
            after,
            was,
            await settingsAt(ctx, since),
            await recordedAt(ctx, path, since),
          )) ?? madePublicRefusal(ctx, path, after, bytes);
    if (refusal) throw new CommandError("refused", refusal);
    let r: ReturnType<typeof w.write>;
    try {
      r = w.write({
        path,
        content: next,
        expected,
        author: AUTHOR,
        reason: added ? "Took out an added block" : "Put back a block",
        mayOpen: "put back",
      });
    } catch (error) {
      if (error instanceof WriteConflict)
        throw new CommandError("conflict", `${path} changed since the margin looked. Look again.`);
      throw error;
    }
    await ctx.checkpoint([path], {
      author: AUTHOR,
      message: `${added ? "Took out an added block of" : "Put back a block of"} ${path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "")}`,
      contents: new Map([[path, Buffer.from(next, "utf8")]]),
    });
    return { path, base: r.hash, text: next };
  },
  format: (o) => `${o.path}: written`,
});

export const marginPutBackProperties = defineCommand({
  name: "margin put-back-properties",
  summary:
    "Undo the agents' changes to a note's properties since a checkpoint: a value goes back to what it was before the agents changed it, an added one goes, a list loses the values they added and gets back the ones they took out",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    fields: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(50)
      .describe("The properties to put back, as the margin named them"),
    base: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe("The base the margin gave. Refused if the note changed since"),
    since: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .describe("The checkpoint the margin compared with"),
  }),
  output: z.object({
    path: z.string(),
    /** The note's hash after the change. */
    base: z.string(),
    /** The note as written, for the editor to show. */
    text: z.string(),
  }),
  positional: ["note"],
  repeated: { field: "fields" },
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, fields, base, since }) {
    const path = fileFor(ctx, note);
    const w = ctx.writer();
    // Read here, through the safe-write path and within the limit: never text sent by a screen.
    const bytes = w.readWithin(path, LARGEST);
    if (bytes === null) throw new CommandError("not_found", `${path} is no longer there.`);
    if (bytes === "big")
      throw new CommandError("refused", "This note is too big to put its properties back.");
    const expected = sha256(bytes);
    if (expected !== base)
      throw new CommandError("conflict", `${path} changed since the margin looked. Look again.`);
    const text = bytes.toString("utf8");
    const was = await ctx.history().showWithin(since, path, CLAIMED * 4);
    if (was === "big")
      throw new CommandError(
        "refused",
        "That saved version is too large to put properties back from.",
      );
    const unexact = notText(bytes, was);
    if (unexact) throw new CommandError("refused", unexact);
    const wasText = was?.toString("utf8") ?? "";
    if (!propertiesOf(wasText) || !propertiesOf(text))
      throw new CommandError(
        "refused",
        "These properties are not written as a list of names and values, so they cannot be put back one by one.",
      );
    // The claims worked out again here, from the note's story: never values sent by a screen.
    const log = await ctx.history().log(path, 200);
    const from = log.find((l) => l.commit === since);
    if (!from)
      throw new CommandError("not_found", "That checkpoint is no longer in this note's history.");
    const claims = await claimedProperties(ctx, path, from, log, text);
    const missing = fields.find((f) => !claims.some((c) => c.field === f));
    if (missing !== undefined)
      throw new CommandError(
        "not_found",
        `The property ${missing} has no agent's change to put back since then.`,
      );
    const chosen = claims.filter((c) => fields.includes(c.field));
    const next = propertiesBack(text, wasText, chosen);
    // The Private rule, on the note as it would be after, against every version a value comes from.
    const refusal = await propertiesRefusal(ctx, path, text, next, chosen);
    if (refusal) throw new CommandError("refused", refusal);
    let r: ReturnType<typeof w.write>;
    try {
      r = w.write({
        path,
        content: next,
        expected,
        author: AUTHOR,
        reason: "Put back properties",
        mayOpen: "put back",
        edits: [propertiesEdit(text, next)],
      });
    } catch (error) {
      if (error instanceof WriteConflict)
        throw new CommandError("conflict", `${path} changed since the margin looked. Look again.`);
      throw error;
    }
    await ctx.checkpoint([path], {
      author: AUTHOR,
      message: `Put back ${fields.join(", ")} of ${basename(path).replace(/\.md$/i, "")}`,
      contents: new Map([[path, Buffer.from(next, "utf8")]]),
    });
    return { path, base: r.hash, text: next };
  },
  format: (o) => `${o.path}: written`,
});
