// A note's history: recent saves from the records and checkpoints from git, read, compared and
// put back. Putting anything back goes through the safe-write path and becomes a checkpoint itself,
// so restoring never loses what was there.

import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import { OpenRecord } from "../athand/record.ts";
import { forgetInBackups } from "../backup/backup.ts";
import { featuresAtStart } from "../features.ts";
import { forgetIfPrivate } from "../files/not-private.ts";
import {
  entriesOf,
  forgetEntryOps,
  listTrash,
  manifestForgetting,
  removeEmptyFolders,
} from "../files/trash.ts";
import { closeTrashIndexAt } from "../files/trash-index.ts";
import { type Burst, burstsOf, type SaveRow } from "../history/bursts.ts";
import { changeWords } from "../history/change-words.ts";
import { diffNotes, type NoteDiff, propertiesOf } from "../history/diff.ts";
import { needles } from "../history/forget.ts";
import { appleGitCanUpdate, gitAdvice } from "../history/git.ts";
import { type HistoryState, NOT_OPENED, savepointName } from "../history/history.ts";
import {
  type PropertyBack,
  type PropStep,
  partWords,
  propertyBack,
} from "../history/property-back.ts";
import { GAP } from "../history/property-claims.ts";
import {
  bodyStart,
  changesOf,
  type Edit,
  describe as inWords,
  lineRange,
  placeRemovals,
  type Reversal,
  reverse,
  type Step,
} from "../history/reverse.ts";
import { parseNote } from "../markdown/parse.ts";
import { platform } from "../platform/platform.ts";
import { policyFromSettings, readPolicy } from "../privacy/classify.ts";
import { LockHeld, takeLock } from "../related/lock.ts";
import { BGE_M3, modelDirOf, modelStateOf } from "../related/model.ts";
import { pathKey } from "../vault/paths.ts";
import { isPrivateNote } from "../vault/private.ts";
import { readSettings } from "../vault/settings.ts";
import { entryKind } from "../vault/vault.ts";
import type { ChangeOp } from "../write/journal.ts";
import { NOT_SAVED, sha256 } from "../write/records.ts";
import { SERVER_PURPOSE, TRASH, VaultHeldError, WriteConflict } from "../write/writer.ts";
import { machineDir } from "./config.ts";
import type { Context } from "./context.ts";
import { AUTHOR, fileFor, READ, report, saved, WRITE, type written } from "./file-commands.ts";
import { propertyStepsFor, sourcesRefusal } from "./property-put-back.ts";
import { CommandError, defineCommand } from "./registry.ts";

const version = z.object({
  id: z.number(),
  at: z.number(),
  author: z.string(),
  reason: z.string(),
  /** Null when the version is "it did not exist yet". */
  hash: z.string().nullable(),
  /** What the save after it changed, in a few plain words ("Added 12 words"), when it can be told. */
  change: z.string().optional(),
});

/** Words as a reader counts them: each Chinese character one, other runs of letters or digits one. */
const WORDS = /\p{Script=Han}|[\p{L}\p{N}]+/gu;

/**
 * What changed from one text to the next, in a few plain words: the words between the parts both
 * share at the start and at the end, so one stretch typed or taken out is counted exactly, and
 * edits in several places are counted as one stretch from the first to the last.
 */
export function changeBetween(before: string | null, after: string | null): string {
  if (before === null) return "Made the note";
  if (after === null) return "Took the note away";
  const a = before.match(WORDS) ?? [];
  const b = after.match(WORDS) ?? [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const out = a.length - start - end;
  const added = b.length - start - end;
  const n = (k: number) => `${k} ${k === 1 ? "word" : "words"}`;
  if (!out && !added) return before === after ? "No change" : "Changed spacing or marks";
  if (!out) return `Added ${n(added)}`;
  if (!added) return `Took out ${n(out)}`;
  return out === added && out <= 3 ? `Changed ${n(out)}` : `Added ${n(added)}, took out ${n(out)}`;
}

const checkpoint = z.object({
  commit: z.string(),
  at: z.number(),
  author: z.string(),
  message: z.string(),
  /** With --words: what it changed, in words ("added 2 lines"), worked out now, never stored. */
  said: z.string().optional(),
});

/** How many save points' words a list works out: the rows the History panel shows. */
const SAID_ROWS = 12;

const AT =
  'A checkpoint\'s id, "save:" and a recent save\'s number, or "now"; a number alone is a recent save';

/** Which version of a note: a recent save, a checkpoint, or the note as it is. */
type Ref = { save: number } | { commit: string } | "now";

/** A version as a person types it. Short numbers are recent saves; checkpoint ids are hex. */
function parseRef(text: string): Ref {
  if (text === "now") return "now";
  const save = /^(?:save:)?(\d{1,6})$/.exec(text);
  if (save) return { save: Number(save[1]) };
  return { commit: text };
}

const title = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

const when = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));

/** A note as it is, or a path history may still know after the file is gone. */
function noteOrPast(ctx: Context, name: string): string {
  // A note's path that has no file now names that path's past, never another note found by its
  // title (Codex, 14 November 2026: words kept for a note that went were listed under a namesake).
  if (/\.md$/i.test(name)) {
    let there = true;
    try {
      there = existsSync(ctx.vault().resolve(name));
    } catch {
      // Refused as a path: looked up as a name below.
    }
    if (!there) return name;
  }
  try {
    return fileFor(ctx, name);
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== "not_found") throw error;
    try {
      ctx.vault().resolve(name);
      return name;
    } catch {
      throw error;
    }
  }
}

/** A note's bytes at one version, and how to name that version to a person. */
async function contentAt(
  ctx: Context,
  path: string,
  at: Ref,
): Promise<{ bytes: Buffer | null; label: string; when?: number; source?: string }> {
  if (at === "now") return { bytes: ctx.writer().read(path), label: "now" };
  if ("save" in at) {
    const records = ctx.writer().records;
    const row = records.db.prepare("select path, at from versions where id = ?").get(at.save) as
      | { path: string; at: number }
      | undefined;
    if (!row || row.path !== path)
      throw new CommandError("not_found", `${path} has no recent save ${at.save}.`);
    return {
      bytes: records.content(at.save),
      label: `the save of ${when(row.at)}`,
      when: row.at,
      source: `save:${at.save}`,
    };
  }
  const commit = await ctx.history().resolve(at.commit);
  if (!commit)
    throw new CommandError("not_found", `No checkpoint ${at.commit} in this vault's history.`);
  const log = await ctx.history().log(path, 1000);
  const c = log.find((l) => l.commit === commit);
  return {
    bytes: await ctx.history().show(commit, path),
    label: c ? `the checkpoint of ${when(c.at)}` : `checkpoint ${commit.slice(0, 7)}`,
    ...(c ? { when: c.at } : {}),
    // The whole id, as the Private check reads it: a short one as history list prints it works too.
    source: commit,
  };
}

/** Text from bytes, or a refusal if they are not text. */
function asText(bytes: Buffer | null, path: string): string | null {
  if (bytes === null) return null;
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes))
    throw new CommandError("refused", `${path} is not text, so it cannot be compared.`);
  return text;
}

/**
 * A note's recent saves, each with what the save after it changed: compared with the next one up,
 * and the newest with the note as it is now. Only the newest 50 are compared, which is more than
 * the screen lists.
 */
function withChanges(ctx: Context, path: string): z.infer<typeof version>[] {
  const records = ctx.writer().records;
  const rows = records.versions(path);
  const text = (b: Buffer | null) => (b === null ? null : b.toString("utf8"));
  /** Each save's text, read once and only when a comparison needs it; undefined if unreadable. */
  const read = new Map<number, string | null | undefined>();
  const contentOf = (id: number) => {
    if (!read.has(id)) {
      try {
        read.set(id, text(records.content(id)));
      } catch {
        read.set(id, undefined);
      }
    }
    return read.get(id);
  };
  return rows.map(({ id, at, author, reason, hash }, i) => {
    if (i >= 50) return { id, at, author, reason, hash };
    // What one save's text changed from another's is worked out once, by the two texts' hashes: a
    // long note's history is listed after every save, and comparing fifty versions each time held
    // the server up.
    const newer = rows[i - 1];
    const key = newer ? `${hash ?? "gone"}>${newer.hash ?? "gone"}` : undefined;
    const known = key === undefined ? undefined : changesBetweenSaves.get(key);
    if (known !== undefined) return { id, at, author, reason, hash, change: known };
    const mine = contentOf(id);
    let after: string | null | undefined;
    if (newer) after = contentOf(newer.id);
    else {
      try {
        after = text(ctx.vault().readBytes(path));
      } catch {
        // Not there now (moved to the trash): the newest save took it away.
        after = null;
      }
    }
    if (mine === undefined || after === undefined) return { id, at, author, reason, hash };
    const change = changeBetween(mine, after);
    if (key !== undefined) remember(key, change);
    return { id, at, author, reason, hash, change };
  });
}

/** What each pair of saved texts changed, by their hashes; the oldest forgotten past a few thousand. */
const changesBetweenSaves = new Map<string, string>();
function remember(key: string, change: string) {
  changesBetweenSaves.set(key, change);
  if (changesBetweenSaves.size > 5000) {
    const oldest = changesBetweenSaves.keys().next().value;
    if (oldest !== undefined) changesBetweenSaves.delete(oldest);
  }
}

/**
 * The History panel's quiet line when git history is off on this computer, so an empty list of
 * checkpoints is not taken for history working: what still shows, and why the rest does not, in
 * the same terms as `doctor` (gitAdvice). Null when history is on, stopped (said elsewhere), or
 * not yet opened by this process (a command run without the server).
 */
export function historyOffLine(
  state: HistoryState,
  o: { system?: NodeJS.Platform; darwin?: string; install?: string | undefined } = {},
): string | null {
  if (state.state !== "off" || state.reason === NOT_OPENED) return null;
  const first = "Saves from the last 7 days show here.";
  if (!/too old/.test(state.reason)) {
    // Pompom's own reasons (the vault's repository, the vault folder) say all there is; anything
    // else is git missing or failing to run, with the one way to get it.
    const own = /^The vault/.test(state.reason);
    const why = /[.!?]$/.test(state.reason) ? state.reason : `${state.reason}.`;
    return `${first} Older history is off: ${why}${own ? "" : ` ${gitAdvice(false, o)}`}`.trimEnd();
  }
  if ((o.system ?? platform().system) !== "darwin")
    return `${first} Older history needs a newer git. ${gitAdvice(true, o)}`.trimEnd();
  return appleGitCanUpdate(o.darwin)
    ? `${first} Older history needs a newer git: update Apple's command-line tools in System Settings, Software Update.`
    : `${first} Older history needs a newer git, which Apple's tools give macOS 15.6 or later.`;
}

export const historyList = defineCommand({
  name: "history list",
  summary: "A note's recent saves and its checkpoints, newest first",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    limit: z.number().int().positive().max(1000).default(50).describe("How many checkpoints"),
    words: z
      .boolean()
      .optional()
      .describe(`Also say what each of the first ${SAID_ROWS} checkpoints changed, in words`),
  }),
  output: z.object({
    path: z.string(),
    versions: z.array(version),
    checkpoints: z.array(checkpoint),
    /** Set when git history is off on this computer: the panel's quiet line (historyOffLine). */
    off: z.string().nullable(),
  }),
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, limit, words }) {
    const path = noteOrPast(ctx, note);
    const checkpoints = await ctx
      .history()
      .log(path, words ? Math.max(limit, SAID_ROWS + 1) : limit);
    if (words) await sayCheckpoints(ctx, path, checkpoints);
    return {
      path,
      versions: withChanges(ctx, path),
      checkpoints: checkpoints.slice(0, limit),
      off: historyOffLine(ctx.history().state),
    };
  },
  format: (o) => {
    const lines = [
      ...o.checkpoints.map(
        (c) => `${c.commit.slice(0, 7)}  ${when(c.at)}  ${c.author}  ${c.said ?? c.message}`,
      ),
      ...(o.versions.length ? ["", "Recent saves:"] : []),
      ...o.versions.map(
        (v) => `${v.id}  ${when(v.at)}  ${v.author}  ${v.reason}${v.change ? `: ${v.change}` : ""}`,
      ),
    ];
    if (o.off) lines.push(...(lines.length ? [""] : []), o.off);
    return lines.length ? lines.join("\n") : `No history for ${o.path} yet.`;
  },
});

/**
 * Each of the first few checkpoints' change in words, compared with the one before it (history
 * props plan, section 4 item 1). Worked out each time it is asked, so no cache holds words from a
 * private note; the first checkpoint, with nothing before it, keeps its message.
 */
async function sayCheckpoints(
  ctx: Context,
  path: string,
  log: Array<z.infer<typeof checkpoint>>,
): Promise<void> {
  const history = ctx.history();
  const texts = new Map<string, string | null>();
  const textAt = async (commit: string) => {
    if (!texts.has(commit)) {
      try {
        texts.set(commit, asText(await history.show(commit, path), path));
      } catch {
        texts.set(commit, null);
      }
    }
    return texts.get(commit) ?? null;
  };
  for (let i = 0; i < Math.min(SAID_ROWS, log.length); i++) {
    const c = log[i] as z.infer<typeof checkpoint>;
    const prev = log[i + 1];
    if (!prev) continue;
    const before = await textAt(prev.commit);
    const after = await textAt(c.commit);
    if (before === null || after === null) continue;
    const said = changeWords(before, after);
    if (said) c.said = said;
  }
}

export const historyShow = defineCommand({
  name: "history show",
  summary: "The text of a note at one recent save or checkpoint",
  input: z
    .object({
      id: z.number().int().optional().describe("A recent save's number, from history list"),
      commit: z.string().optional().describe("A checkpoint's id, from history list"),
      note: z.string().optional().describe("The note, with --commit"),
    })
    .refine((v) => v.id !== undefined || (v.commit !== undefined && v.note !== undefined), {
      message: "Give a recent save's number, or a checkpoint's id with the note",
    }),
  output: z.object({
    path: z.string(),
    existed: z.boolean(),
    text: z.string().nullable(),
  }),
  positional: ["id"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { id, commit, note }) {
    let path: string;
    let bytes: Buffer | null;
    if (id !== undefined) {
      const records = ctx.writer().records;
      const row = records.db.prepare("select path from versions where id = ?").get(id) as
        | { path: string }
        | undefined;
      if (!row) throw new CommandError("not_found", `No version ${id}.`);
      path = row.path;
      bytes = records.content(id);
    } else {
      path = noteOrPast(ctx, note as string);
      bytes = (await contentAt(ctx, path, { commit: commit as string })).bytes;
    }
    const text = bytes ? bytes.toString("utf8") : null;
    // A file that is not text is not shown as text.
    const isText = text !== null && Buffer.from(text, "utf8").equals(bytes as Buffer);
    return { path, existed: bytes !== null, text: isText ? text : null };
  },
  format: (o) => (o.existed ? (o.text ?? "(not text)") : `${o.path} did not exist then.`),
});

const HASH = z.string().regex(/^[0-9a-f]{64}$/);
/** A note's version as confirmed: its hash, or "none" for a note that is not there. */
const BASE = z.union([HASH, z.literal("none")]);

/** What a restore wrote, or, with no base given, the base to give it: nothing is written then. */
const restored = z.object({
  path: z.string(),
  written: z.boolean(),
  /** The note's hash as it is now, or "none" when it is not there: run again with --base this. */
  base: z.string(),
  hash: z.string().optional(),
  changedAfter: z.boolean().optional(),
  durable: z.boolean().optional(),
  /**
   * With --preview: the restore as one edit on the note as it is now (offsets in its text, as on
   * disk), for the editor to make so that Cmd-Z takes it out; absent when either is not text.
   */
  edits: z.array(z.object({ from: z.number(), to: z.number(), insert: z.string() })).optional(),
  /** With --preview: the reason it is saved with, which names no private words. */
  reason: z.string().optional(),
  /** With --preview: why it may not be put back (the Private rule), and nothing is offered. */
  refused: z.string().optional(),
});

/** One edit turning `now` into `then`: what lies between their common start and common end. */
export function wholeEdit(now: string, then: string): { from: number; to: number; insert: string } {
  let start = 0;
  const most = Math.min(now.length, then.length);
  while (start < most && now.charCodeAt(start) === then.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < most - start &&
    now.charCodeAt(now.length - 1 - end) === then.charCodeAt(then.length - 1 - end)
  )
    end++;
  // Never between the two halves of a surrogate pair, nor between a CR and its LF.
  const split = (t: string, i: number) =>
    i > 0 &&
    i < t.length &&
    ((t.charCodeAt(i) >= 0xdc00 && t.charCodeAt(i) <= 0xdfff) ||
      (t[i - 1] === "\r" && t[i] === "\n"));
  while (start > 0 && (split(now, start) || split(then, start))) start--;
  while (end > 0 && (split(now, now.length - end) || split(then, then.length - end))) end--;
  return { from: start, to: now.length - end, insert: then.slice(start, then.length - end) };
}

/**
 * A whole version put back passes the Private check as History's put-back does: private when it
 * was saved (its recorded privacy, or the private tags and folders of its time), private now, or
 * not known; never today's tags alone.
 */
async function revertRefusal(
  ctx: Context,
  path: string,
  old: Buffer,
  source: string,
): Promise<string | undefined> {
  const r = await sourcesRefusal(ctx, path, old, [source]);
  return r?.replace(/^That part was written/, "That version was saved");
}

const notWritten = (o: z.infer<typeof restored>, what: string) =>
  `Nothing was written. To put back ${what} on ${o.path} as it is now, run this again with --base ${o.base}.`;

export const historyRevert = defineCommand({
  name: "history revert",
  summary: "Put a whole note back as it was; the current version is kept in history",
  input: z
    .object({
      note: z.string().min(1).describe("A note's path, title or alias"),
      id: z.number().int().optional().describe("A recent save's number, from history list"),
      commit: z.string().optional().describe("A checkpoint's id, from history list"),
      base: BASE.optional().describe(
        'The note\'s hash when you confirmed, or "none" if it was not there. Without it nothing is written; refused if the note changed since',
      ),
      preview: z
        .boolean()
        .optional()
        .describe(
          "Write nothing; give the restore as one edit on the note as it is now, and whether it is refused",
        ),
    })
    .refine((v) => (v.id === undefined) !== (v.commit === undefined), {
      message: "Give a recent save's number or a checkpoint's id",
    }),
  output: restored,
  positional: ["note", "id"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, id, commit, base, preview }) {
    const path = noteOrPast(ctx, note);
    const w = ctx.writer();
    const current = w.hashOf(path);
    const at = id !== undefined ? { save: id } : { commit: commit as string };
    if (preview) {
      const old = await contentAt(ctx, path, at);
      if (!old.bytes)
        throw new CommandError(
          "refused",
          `${path} did not exist at ${old.label}. Move the note to the trash instead.`,
        );
      // The Private rule, as for any put-back: words written while the note was private never
      // come back into a note that is not private now.
      const refused = await revertRefusal(ctx, path, old.bytes, old.source as string);
      // The base is the hash of the very bytes the edit is worked out on, read once after the
      // reads above: never a hash taken before them over text that changed since (Codex review).
      const read = w.read(path);
      const nowBytes = read ?? Buffer.alloc(0);
      const shown = {
        path,
        written: false,
        base: read ? sha256(read) : "none",
        reason: `Put back ${old.label}`,
      };
      if (refused) return { ...shown, refused };
      const then = old.bytes.toString("utf8");
      const now = nowBytes ? nowBytes.toString("utf8") : "";
      const text = (b: Buffer, t: string) => Buffer.from(t, "utf8").equals(b);
      if (!nowBytes || !text(old.bytes, then) || !text(nowBytes, now)) return shown;
      const e = wholeEdit(now, then);
      return { ...shown, edits: e.from === e.to && e.insert === "" ? [] : [e] };
    }
    // Bound to the version you confirmed, not to one read just now: a change made after you looked
    // is never overwritten by the restore. Without a base, nothing is written.
    if (base === undefined) return { path, written: false, base: current ?? "none" };
    if (base !== (current ?? "none"))
      throw new CommandError(
        "conflict",
        `${path} changed since you confirmed. Look again, then put the version back.`,
        { hash: current ?? "" },
      );
    const old = await contentAt(ctx, path, at);
    if (!old.bytes)
      throw new CommandError(
        "refused",
        `${path} did not exist at ${old.label}. Move the note to the trash instead.`,
      );
    const refused = await revertRefusal(ctx, path, old.bytes, old.source as string);
    if (refused) throw new CommandError("refused", refused);
    const r = w.write({
      path,
      content: old.bytes,
      expected: base === "none" ? null : base,
      author: AUTHOR,
      reason: `Put back ${old.label}`,
      mayOpen: "put back",
    });
    // Put back with words that make it private: its table answer leaves the public settings file.
    forgetIfPrivate(w, { index: ctx.index(), vault: w.vault }, path, AUTHOR);
    await ctx.checkpoint([path], {
      author: AUTHOR,
      message: `Put back ${title(path)} as it was${old.when ? ` on ${when(old.when)}` : ""}`,
      contents: new Map([[path, old.bytes]]),
    });
    return { ...report(path, r), written: true, base };
  },
  format: (o) =>
    o.written
      ? saved("Put back an earlier version of")(o as z.infer<typeof written>)
      : o.refused
        ? o.refused
        : o.edits
          ? o.edits.length === 0
            ? `${o.path} is already as it was then.`
            : `Would ${o.reason?.toLowerCase() ?? "put back that version"} on ${o.path}; nothing was written.`
          : notWritten(o, "that version"),
});

const noteDiff = z.object({
  changed: z.boolean(),
  properties: z.array(z.record(z.string(), z.unknown())),
  propertiesText: z.record(z.string(), z.unknown()).optional(),
  blocks: z.array(z.record(z.string(), z.unknown())),
});

export const historyDiff = defineCommand({
  name: "history diff",
  summary: "How a note changed between two versions: properties, moved blocks, words",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    from: z.string().optional().describe(`${AT}; the newest checkpoint when left out`),
    to: z.string().default("now").describe(AT),
  }),
  output: z.object({
    path: z.string(),
    from: z.string(),
    to: z.string(),
    /** The hash of the text compared against: a restore names it, so it never uses a stale diff. */
    base: z.string().nullable(),
    diff: noteDiff,
  }),
  positional: ["note"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, from, to }) {
    const path = noteOrPast(ctx, note);
    const newest = (await ctx.history().log(path, 1))[0]?.commit;
    const start = from ? parseRef(from) : newest ? { commit: newest } : undefined;
    if (!start)
      throw new CommandError("not_found", `${path} has no checkpoint yet to compare with.`);
    const a = await contentAt(ctx, path, start);
    const b = await contentAt(ctx, path, parseRef(to));
    const diff = diffNotes(asText(a.bytes, path) ?? "", asText(b.bytes, path) ?? "");
    return {
      path,
      from: a.label,
      to: b.label,
      base: b.bytes ? sha256(b.bytes) : null,
      diff: diff as z.infer<typeof noteDiff>,
    };
  },
  format: (o) => describeDiff(o.path, o.from, o.to, o.diff as unknown as NoteDiff),
});

/** A diff in a few lines for the terminal; the Note screen draws it properly. */
function describeDiff(path: string, from: string, to: string, d: NoteDiff): string {
  if (!d.changed) return `${path} is the same at ${from} and ${to}.`;
  const short = (t: string) => {
    const one = t.replace(/\s+/g, " ").trim();
    return one.length > 70 ? `${one.slice(0, 67)}…` : one;
  };
  const lines = [`${path}, from ${from} to ${to}:`];
  for (const p of d.properties)
    lines.push(
      p.change === "changed"
        ? `  ${p.field}: changed`
        : `  ${p.field}: ${p.change} ${p.values.map(String).join(", ")}`,
    );
  d.blocks.forEach((b, i) => {
    const n = `${i + 1}.`.padEnd(4);
    if (b.type === "added") lines.push(`  ${n}added    ${short(b.after.text)}`);
    else if (b.type === "removed") lines.push(`  ${n}removed  ${short(b.before.text)}`);
    else if (b.type === "moved") lines.push(`  ${n}moved    ${short(b.after.text)}`);
    else lines.push(`  ${n}changed  ${short(b.after.text)}`);
  });
  return lines.join("\n");
}

/** Replace whole lines `from` to `to` (1-based, inclusive) with `insert`; `to < from` inserts. */
export function replaceLines(text: string, from: number, to: number, insert: string): string {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  const a = starts[from - 1] ?? text.length;
  const b = starts[to] ?? text.length;
  let lead = text.slice(0, a);
  // Put after a last line with no line ending: give it one, in the note's own style.
  if (a === text.length && lead !== "" && !lead.endsWith("\n"))
    lead += text.includes("\r\n") ? "\r\n" : "\n";
  const rest = text.slice(b);
  // Text that ends without a line ending, put before more lines, gets one.
  const tail = insert !== "" && rest !== "" && !insert.endsWith("\n");
  return lead + insert + (tail ? (text.includes("\r\n") ? "\r\n" : "\n") : "") + rest;
}

/**
 * Why words from an earlier version may not be put into this note: they were written while the
 * note was private, and the note (as it would be after) is not private now, so they could leave
 * Pompom. Unknown counts as private. The History restore and the margin's put-back share it.
 */
export function putBackRefusal(
  ctx: Context,
  path: string,
  after: Buffer,
  earlier: Buffer | null,
  /**
   * The vault's settings as they were at that version (Codex: judged by today's tags alone, a part
   * written under a private tag since retired came back public). "unknown" when they could not be
   * read: then the part counts as private.
   */
  earlierSettings?: Buffer | null | "unknown",
  /** A recent save's privacy as recorded when it was saved, where the part comes from one. */
  earlierRecorded?: "public" | "private" | "unknown",
): string | undefined {
  const tags = readPolicy(ctx.vault()).tags;
  if (isPrivateNote(path, after, tags ?? [])) return undefined;
  // Properties that cannot be read leave the tags unknown, which counts as private (Codex).
  let judged = earlier;
  const unreadable = (() => {
    if (!earlier) return false;
    const then = earlier.toString("utf8");
    const n = parseNote(path, then);
    if (n.propertyError === undefined && n.tagsComplete) return false;
    // The same front matter as the note's now, byte for byte (one that is not a map, kept as it
    // is while a paragraph comes back): its tags are today's, judged above with the note as it
    // would be. The words are judged alone, and only if they can be read themselves (review,
    // 22 November 2026: a body the parser could not read stays unknown).
    const front = then.slice(0, bodyStart(then));
    const now = after.toString("utf8");
    if (front === "" || front !== now.slice(0, bodyStart(now))) return true;
    const body = then.slice(front.length);
    if (!parseNote(path, body).tagsComplete) return true;
    judged = Buffer.from(body, "utf8");
    return false;
  })();
  if (earlierRecorded === "private" || earlierRecorded === "unknown" || unreadable)
    return "That part was written while the note was private, and the note is not private now. Make it private again first, then put it back.";
  const thenTags =
    earlierSettings === undefined
      ? []
      : earlierSettings === "unknown"
        ? null
        : policyFromSettings(earlierSettings).tags;
  const privateThen = thenTags === null || isPrivateNote(path, judged, thenTags);
  if (tags !== null && !privateThen && !isPrivateNote(path, judged, tags)) return undefined;
  return tags === null
    ? "Pompom cannot read which tags are private just now, so nothing is put back. Try again in a moment."
    : "That part was written while the note was private, and the note is not private now. Make it private again first, then put it back.";
}

/**
 * Why a part put back, or taken out, may not be written: the note as it is now is private, or not
 * known, and it would be public after. Asked of every put-back of less than a whole version (Codex
 * and Stream C, 14 December 2026); a whole version put back is your own choice of that version.
 */
export function madePublicRefusal(
  ctx: Context,
  path: string,
  after: Buffer,
  now: Buffer,
): string | undefined {
  return putBackRefusal(ctx, path, after, now) === undefined
    ? undefined
    : "The note is private, or its properties cannot be read, and this would make it public. If you mean that, take out its private tag or mend its properties first.";
}

export const historyRestore = defineCommand({
  name: "history restore",
  summary: "Put back one part of a note from an earlier version, as history diff numbers it",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    from: z.string().min(1).describe(AT),
    part: z.number().int().positive().describe("The change's number, from history diff"),
    base: HASH.optional().describe(
      "The base history diff gave. Without it nothing is written; refused if the note changed since that diff",
    ),
  }),
  output: restored.extend({
    /** How a removed part was placed: exactly, or after or before a neighbour, with why. */
    placed: z.string().optional(),
    reason: z.string().optional(),
  }),
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, from, part, base }) {
    const path = fileFor(ctx, note);
    const w = ctx.writer();
    const nowBytes = w.read(path);
    if (!nowBytes) throw new CommandError("not_found", `${path} is no longer there.`);
    const expected = sha256(nowBytes);
    // The part is numbered on the comparison you saw: without its base, nothing is written.
    if (base === undefined) return { path, written: false, base: expected };
    if (base !== expected)
      throw new CommandError(
        "conflict",
        `${path} changed since that comparison. Compare again, then put the part back.`,
      );
    const now = asText(nowBytes, path) as string;
    const old = await contentAt(ctx, path, parseRef(from));
    const was = asText(old.bytes, path) ?? "";
    const d = diffNotes(was, now);
    const change = d.blocks[part - 1];
    if (!change)
      throw new CommandError("not_found", `Change ${part} is not one history diff lists.`);
    let next: string;
    let placed: { placed?: string; reason?: string } = {};
    if (change.type === "added")
      next = replaceLines(now, change.after.lines.from, change.after.lines.to, "");
    else if (change.type === "changed" || change.type === "moved")
      next = replaceLines(now, change.after.lines.from, change.after.lines.to, change.before.text);
    else {
      // A removed block goes back between its neighbours, by the same rules as putting back what a
      // change deleted: found surely in the note now, directly or through an edit, so a paragraph
      // never lands under the title because the one before it was edited.
      const [p] = placeRemovals(
        was,
        now,
        now,
        [lineRange(was, change.before.lines.from, change.before.lines.to)],
        true,
      );
      if (!p || p.status === "nowhere" || p.at === undefined)
        throw new CommandError(
          "refused",
          "Pompom cannot tell where that part went. Put the whole version back, or copy it from history show.",
        );
      if (p.status === "there") throw new CommandError("refused", "That part is already there.");
      next = now.slice(0, p.at) + p.text + now.slice(p.at);
      placed = {
        placed: p.status === "exact" ? "exact" : p.status,
        ...(p.reason ? { reason: p.reason } : {}),
      };
    }
    // The rule as it stood then: a checkpoint's own settings, or a recent save's recorded privacy
    // (Codex: a save's id names the note's version, never the settings').
    const ref = parseRef(from);
    let settingsThen: Buffer | null | "unknown" | undefined;
    let recorded: "public" | "private" | "unknown" | undefined;
    if (typeof ref === "object" && "save" in ref) recorded = w.records.versionPrivacy(ref.save);
    else if (ref !== "now")
      try {
        settingsThen = (await contentAt(ctx, "pompom.yaml", ref)).bytes;
      } catch {
        settingsThen = "unknown";
      }
    const after = Buffer.from(next, "utf8");
    const refusal =
      putBackRefusal(ctx, path, after, old.bytes, settingsThen, recorded) ??
      madePublicRefusal(ctx, path, after, nowBytes);
    if (refusal) throw new CommandError("refused", refusal);
    // Written only over the text this was worked out from: an edit made meanwhile is never lost.
    const r = w.write({
      path,
      content: next,
      expected,
      author: AUTHOR,
      reason: `Put back part of ${old.label}`,
      mayOpen: "put back",
    });
    // Put back with words that make it private: its table answer leaves the public settings file.
    forgetIfPrivate(w, { index: ctx.index(), vault: w.vault }, path, AUTHOR);
    await ctx.checkpoint([path], {
      author: AUTHOR,
      message: `Put back part of ${title(path)} from ${old.label}`,
      contents: new Map([[path, Buffer.from(next, "utf8")]]),
    });
    return { ...report(path, r), written: true, base, ...placed };
  },
  format: (o) =>
    o.written
      ? `${saved("Put back part of")(o as z.infer<typeof written>)}${o.reason ? `\nPlaced with less certainty: ${o.reason}` : ""}`
      : notWritten(o, "that part"),
});

// ---------------------------------------------------------------------------------------------
// Putting back what a change deleted, together

/** Rows in recent saves that are not saves of the note: never steps of its history. */
const NOT_SAVES = new Set([
  "Interrupted by a crash; it may not have been saved",
  "Set aside for another app's version",
  "Typed but not saved",
]);

/** One entry of a note's history, with its bursts: Editing now, or a checkpoint. */
interface Entry {
  /** "now", or the checkpoint's full id. */
  entry: string;
  /** The checkpoint just before, or null for none. */
  beforeRef: string | null;
  /** The note just before the entry; null when there is nothing before it. */
  before: string | null;
  /** The note just after it: the checkpoint's version, or the note now. */
  after: string;
  bursts: Burst[];
  /** For Editing now: the note's hash now. */
  hash: string | null;
}

/** Seconds, as git keeps a checkpoint's time. */
const second = (ms: number) => Math.floor(ms / 1000) * 1000;

/** A run of saves as rows for bursts, oldest first, each with the text from before it. */
function rowsOf(
  ctx: Context,
  versions: Array<{ id: number; at: number }>,
  path: string,
): SaveRow[] {
  const records = ctx.writer().records;
  return [...versions]
    .sort((a, b) => a.id - b.id)
    .map((v) => ({ id: v.id, at: v.at, before: asText(records.content(v.id), path) ?? "" }));
}

/** Editing now, or a checkpoint, of a note, with the bursts it holds. */
async function entryOf(ctx: Context, path: string, name: string): Promise<Entry> {
  const w = ctx.writer();
  const history = ctx.history();
  // Words a save could not write were never on disk: no step of the note's history (Codex).
  const saves = w.records
    .versions(path)
    .filter((v) => !NOT_SAVES.has(v.reason) && !v.reason.startsWith(NOT_SAVED));
  if (name === "now") {
    const nowBytes = w.read(path);
    // Gone, such as just moved or renamed: nothing is being edited here.
    if (!nowBytes)
      return { entry: "now", beforeRef: null, before: null, after: "", bursts: [], hash: null };
    const now = asText(nowBytes, path) as string;
    const last = (await history.log(path, 1))[0];
    const checkpointed = last ? asText(await history.show(last.commit, path), path) : null;
    const rows = rowsOf(
      ctx,
      saves.filter((v) => !v.checkpointed),
      path,
    );
    let bursts = burstsOf(rows, now);
    const before = checkpointed ?? rows[0]?.before ?? null;
    // Changed with no save of Pompom's, such as by another app: one burst.
    if (bursts.length === 0 && before !== null && before !== now) {
      const at = ctx.now ?? Date.now();
      bursts = [{ id: 0, at, end: at, saves: [], before, after: now }];
    }
    return {
      entry: "now",
      beforeRef: last?.commit ?? null,
      before,
      after: now,
      bursts: bursts.filter((b) => b.before !== b.after),
      hash: sha256(nowBytes),
    };
  }
  const save = /^(?:save:)?(\d{1,9})$/.exec(name);
  if (save) {
    const id = Number(save[1]);
    const row = saves.find((v) => v.id === id);
    if (!row) throw new CommandError("not_found", `${path} has no recent save ${id}.`);
    if (!row.checkpointed) return entryOf(ctx, path, "now");
    const log = await history.log(path, 1000);
    const holder = [...log].reverse().find((c) => c.at >= second(row.at));
    if (!holder) throw new CommandError("not_found", `No checkpoint holds recent save ${id}.`);
    return entryOf(ctx, path, holder.commit);
  }
  const commit = await history.resolve(name);
  if (!commit)
    throw new CommandError("not_found", `No checkpoint ${name} in this vault's history.`);
  const log = await history.log(path, 1000);
  const at = log.findIndex((c) => c.commit === commit);
  if (at < 0) throw new CommandError("not_found", `Checkpoint ${name} did not change ${path}.`);
  const c = log[at] as { commit: string; at: number };
  const prev = log[at + 1];
  const before = prev ? asText(await history.show(prev.commit, path), path) : null;
  const after = asText(await history.show(commit, path), path) ?? "";
  // Its saves: made after the checkpoint before it, up to this one, and joined to it by their text.
  let rows = rowsOf(
    ctx,
    saves.filter(
      (v) => v.checkpointed && second(v.at) <= c.at && (!prev || second(v.at) >= prev.at),
    ),
    path,
  );
  const start = before === null ? 0 : rows.findIndex((r) => r.before === before);
  rows = start < 0 ? [] : rows.slice(start);
  // A save that starts from this checkpoint's own text belongs to the session after it, even when
  // made in the same second: the rows end there.
  const next = rows.findIndex((r, i) => i > 0 && r.before === after);
  if (next > 0) rows = rows.slice(0, next);
  while (rows.length && (rows[rows.length - 1] as SaveRow).before === after) rows.pop();
  let bursts = burstsOf(rows, after);
  if (bursts.length === 0 || (bursts[0] as Burst).before !== (before ?? ""))
    bursts = [{ id: 0, at: c.at, end: c.at, saves: [], before: before ?? "", after }];
  return {
    entry: commit,
    beforeRef: prev?.commit ?? null,
    before,
    after,
    bursts: bursts.filter((b) => b.before !== b.after),
    hash: null,
  };
}

/** What a burst deleted from the body, in words, or null if it deleted nothing there. */
function deletedWords(b: { before: string; after: string }): string | null {
  const before = b.before.slice(bodyStart(b.before));
  const ch = changesOf(before, b.after.slice(bodyStart(b.after)));
  if (ch.rough) return null;
  const removed = ch.removed.filter((r) => !r.replaced);
  if (!removed.length) return null;
  const w = inWords(before, removed);
  return w === "some text" ? null : w;
}

const burstOut = z.object({
  /** Its first save's number, or 0 for a change with no saves recorded. */
  id: z.number(),
  at: z.number(),
  end: z.number(),
  saves: z.number(),
  /** What it deleted from the body, in words ("3 paragraphs and a list"), or null for nothing. */
  deleted: z.string().nullable(),
  /**
   * What it did, body first then properties: "deleted a paragraph and removed the tag #travel".
   * Worked out from the versions each time, never kept or written into a commit message.
   */
  words: z.string(),
});

export const historyBursts = defineCommand({
  name: "history bursts",
  summary: "What a change did, as groups of saves made close together, and what each deleted",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    entry: z
      .string()
      .default("now")
      .describe("\"now\" for Editing now, a checkpoint's id, or a recent save's number"),
  }),
  output: z.object({
    path: z.string(),
    entry: z.string(),
    /** The checkpoint just before, to compare with; null for none. */
    before: z.string().nullable(),
    /** True when nothing came before: the note's start, which has nothing to put back. */
    first: z.boolean(),
    /** For Editing now, the note's hash: what a put-back made from this is bound to. */
    base: z.string().nullable(),
    bursts: z.array(burstOut),
  }),
  positional: ["note", "entry"],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note, entry }) {
    const path = noteOrPast(ctx, note);
    const e = await entryOf(ctx, path, entry);
    return {
      path,
      entry: e.entry,
      before: e.beforeRef,
      first: e.before === null && e.entry !== "now",
      base: e.hash,
      bursts: e.bursts.map((b) => ({
        id: b.id,
        at: b.at,
        end: b.end,
        saves: b.saves.length,
        deleted: deletedWords(b),
        words: changeWords(b.before, b.after),
      })),
    };
  },
  format: (o) =>
    o.bursts.length
      ? o.bursts
          .map((b) => `${String(b.id).padEnd(6)} ${when(b.at)}  ${b.words || "no change"}`)
          .join("\n")
      : "Nothing changed here.",
});

const partOut = z.object({
  /** Which burst it came from, by the burst's id. */
  burst: z.number(),
  /** Put back ("deleted"), or taken out ("added"). */
  kind: z.enum(["deleted", "added"]),
  /** exact, after, before, apart, there (already in its place) or nowhere (shown with Copy). */
  status: z.string(),
  /** Why it is placed with less certainty, in plain words. */
  reason: z.string().optional(),
  /** duplicate, similar or id: needs your choice, or says its block id was dropped. */
  flag: z.string().optional(),
  /** For a similar paragraph: the heading it is under now. */
  under: z.string().optional(),
  /** Whether this action puts it back (or takes it out). */
  included: z.boolean(),
  /** The text itself, for the preview and for Copy. */
  text: z.string(),
  /** Where it goes in the note now, for the preview. */
  at: z.number().optional(),
  /** For a part of the properties: its field. */
  field: z.string().optional(),
});

/** Numbers as a person types them: "2,3". */
const numbers = (text: string | undefined) =>
  text === undefined ? undefined : text.split(",").map((n) => Number(n.trim()));

/** Apply edits made on one version of a text. */
function applied(text: string, edits: Edit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.from - a.from))
    out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

interface Worked {
  now: string;
  hash: string;
  rev: Reversal;
  /** What comes back in the properties (section 2 of docs/history-props-plan.md). */
  props: PropertyBack;
  /** Why the properties given back may not be written under the Private rule. */
  /** Why the put-back may not be written under the Private rule, body and properties. */
  propsRefused?: string;
  /** Every part placed exactly, body and properties, with nothing to choose: one click. */
  exact: boolean;
  /** The note as it would be, and the edits on `now` that make it, properties first. */
  result: string;
  edits: Edit[];
  /** The version just before the earliest chosen burst, for Restore the version before this. */
  restore?: { id: number } | { commit: string };
  /** The changes reversed, in the order of the steps. */
  steps: Step[];
  /** The bursts worked, by id, in the order of the steps. */
  ids: number[];
  /** The note's first version: nothing before it. */
  first: boolean;
  /** How many of the bursts asked for were gone (only with `skipGone`). */
  gone: number;
}

/**
 * The property put-back's edit first, then the body's: one edit at the very start of a note with
 * no properties and a body edit there too are joined, the properties above the returning words.
 */
function withProperties(prop: Edit | null, body: Edit[]): Edit[] {
  if (!prop) return body;
  const same = body.findIndex((e) => e.from === prop.to && prop.from === prop.to);
  if (same >= 0) {
    const e = body[same] as Edit;
    return body.map((x, k) => (k === same ? { ...e, insert: prop.insert + e.insert } : x));
  }
  return [prop, ...body];
}

/**
 * The note's property steps for a put-back, oldest first: each burst of the entry (chosen or not),
 * then, for a save point, every step after it to now, read as the agents' properties line reads
 * them. What cannot be read is a gap, which leaves the properties as they are.
 */
async function propertyStory(
  ctx: Context,
  path: string,
  e: Entry,
  chosen: Burst[],
  now: string,
): Promise<PropStep[]> {
  const mapOf = (t: string) => propertiesOf(t) ?? null;
  const ids = new Set(chosen.map((b) => b.id));
  const whole = chosen.length === 1 && chosen[0]?.id === 0 && chosen[0].saves.length === 0;
  const bursts = whole ? chosen : e.bursts;
  const out: PropStep[] = bursts.map((b) => ({
    before: mapOf(b.before),
    after: mapOf(b.after),
    chosen: whole || ids.has(b.id),
    burst: b.id,
    beforeText: b.before,
    // Where the words before it come from: its first save, or the save point before the entry.
    source: b.saves.length ? `save:${b.saves[0]}` : (e.beforeRef ?? ""),
  }));
  if (e.entry !== "now") {
    const log = await ctx.history().log(path, 1000);
    const from = log.find((c) => c.commit === e.entry);
    if (!from) out.push({ before: null, after: null, chosen: false });
    else
      for (const s of await propertyStepsFor(ctx, path, from, log, now))
        out.push(
          s === GAP
            ? { before: null, after: null, chosen: false }
            : { before: s.before, after: s.after, chosen: false },
        );
  } else {
    const last = out[out.length - 1];
    const nowMap = mapOf(now);
    // Changed since the last save read, such as by another app: a step of its own.
    if (last && keyOfMap(last.after) !== keyOfMap(nowMap))
      out.push({ before: last.after, after: nowMap, chosen: false });
  }
  return out;
}

const keyOfMap = (m: unknown) => {
  try {
    return JSON.stringify(m);
  } catch {
    return String(m);
  }
};

/** A list in plain words: "a, b and c". */
function joinWords(list: string[]): string {
  return list.length <= 1
    ? (list[0] ?? "")
    : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/**
 * A put-back's words as a change's reason, which may become a save point's message: the body's
 * words, and the properties only counted, never named (docs/history-props-plan.md, section 1).
 */
function reasonOf(body: string, properties: number): string {
  const props =
    properties === 0 ? "" : properties === 1 ? "a property" : `${properties} properties`;
  const said = [body, props].filter(Boolean);
  return said.length ? `Put back ${joinWords(said)}` : "Nothing to put back";
}

/**
 * What a burst offers (docs/history-props-plan.md, section 3): Put back when any part comes back
 * or awaits your choice; otherwise one line why, and Restore the version before this.
 */
function offerOf(
  w: Worked,
  refused: string | undefined,
): {
  offer: "putBack" | "restore" | "none";
  why?: string;
  restore?: { id: number } | { commit: string };
} {
  if (refused) return { offer: "none", why: refused };
  const awaits =
    w.rev.stretches.some((x) => !x.included && (x.flag === "duplicate" || x.flag === "similar")) ||
    w.props.parts.some((p) => p.outcome === "choose" && !p.included);
  if (w.edits.length > 0 || awaits) return { offer: "putBack" };
  const deleted = w.rev.stretches.filter((x) => x.kind === "deleted");
  const parts = [...deleted.map((x) => x.status), ...w.props.parts.map((p) => p.outcome)];
  const firstUp = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  const left = w.props.parts.find((p) => p.outcome === "left");
  const why = w.rev.rough
    ? "Much of the note changed, so no part can be placed surely."
    : parts.length === 0
      ? "Nothing was deleted here."
      : parts.every((s) => s === "there")
        ? "Everything this deleted is in the note again."
        : deleted.some((x) => x.status === "nowhere")
          ? "Pompom cannot tell where what this deleted would go now."
          : left?.reason
            ? firstUp(left.reason)
            : "Nothing of this can be put back now.";
  return w.restore ? { offer: "restore", why, restore: w.restore } : { offer: "none", why };
}

/** The put-back worked out on the note as it is, for one entry and some of its bursts. */
async function workOut(
  ctx: Context,
  path: string,
  o: {
    entry: string;
    parts: "deleted" | "all";
    bursts?: number[];
    also?: number[];
    /** Bursts gone since they were read are left out, and counted in `gone`, not refused. */
    skipGone?: boolean;
  },
): Promise<Worked> {
  const nowBytes = ctx.writer().read(path);
  if (!nowBytes) throw new CommandError("not_found", `${path} is no longer there.`);
  const now = asText(nowBytes, path) as string;
  const e = await entryOf(ctx, path, o.entry);
  const save = /^(?:save:)?(\d{1,9})$/.exec(o.entry);
  let chosen: Burst[];
  let gone = 0;
  if (o.bursts) {
    chosen = e.bursts.filter((b) => o.bursts?.includes(b.id));
    const missing = o.bursts.filter((id) => !chosen.some((b) => b.id === id));
    gone = missing.length;
    if (missing.length && !o.skipGone)
      throw new CommandError(
        "not_found",
        `No burst ${missing.join(", ")} in that change. See history bursts.`,
      );
  } else if (save) chosen = e.bursts.filter((b) => b.saves.includes(Number(save[1])));
  else chosen = [{ id: 0, at: 0, end: 0, saves: [], before: e.before ?? "", after: e.after }];
  const steps: Step[] = chosen.map((b) => ({ before: b.before, after: b.after }));
  const rev = reverse(steps, now, {
    parts: o.parts,
    ...(o.also ? { also: new Set(o.also) } : {}),
  });
  // The properties: what the chosen bursts removed or replaced, unless set again since; undoing a
  // change whole ("all") puts each field it touched back as it was (history-props plan, section 5).
  const props = propertyBack(
    await propertyStory(ctx, path, e, chosen, now),
    now,
    new Set((o.also ?? []).map((n) => n - rev.stretches.length).filter((n) => n >= 0)),
    o.parts === "all",
  );
  const edits = withProperties(props.edit, rev.edits);
  const result = applied(now, edits);
  const sources = props.parts.filter((p) => p.included).map((p) => p.source);
  // The Private rule, judged per source version as history judges it (3.11): private when it was
  // saved (a recent save's recorded privacy, a save point's tags and folders from its own
  // settings), private now, or not known; never today's tags alone. Nor may the note itself become
  // public by it: a property taken out, words undone inside its properties, or a paragraph put back
  // above ones that cannot be read (Codex, 14 December 2026), so every put-back is asked.
  const sourceOf = (b: Burst | undefined) =>
    !b || b.before === "" ? undefined : b.saves.length ? `save:${b.saves[0]}` : e.beforeRef;
  const bodySources = rev.stretches
    .filter((x) => x.included && x.kind === "deleted")
    .map((x) => sourceOf(chosen[x.step]))
    .filter((x): x is string => !!x);
  // Text from a version not known at all (a burst with nothing recorded before it) counts as
  // private, unless the note will be private.
  const unknownBody = rev.stretches.some(
    (x) => x.included && x.kind === "deleted" && !sourceOf(chosen[x.step]),
  );
  const after = Buffer.from(result, "utf8");
  const propsRefused =
    (edits.length ? madePublicRefusal(ctx, path, after, nowBytes) : undefined) ??
    (sources.length || bodySources.length
      ? await sourcesRefusal(ctx, path, after, [...sources, ...bodySources])
      : undefined) ??
    (unknownBody ? putBackRefusal(ctx, path, after, null, "unknown") : undefined);
  const left = props.parts.some(
    (p) => p.outcome === "left" || p.outcome === "choose" || p.place === "end",
  );
  const bodySure =
    !rev.rough &&
    rev.stretches.every((x) => (x.status === "exact" || x.status === "there") && !x.flag);
  const exact = props.parts.length === 0 ? rev.exact : edits.length > 0 && bodySure && !left;
  const earliest = chosen[0];
  const restore = earliest?.saves.length
    ? { id: earliest.saves[0] as number }
    : e.beforeRef
      ? { commit: e.beforeRef }
      : undefined;
  return {
    now,
    hash: sha256(nowBytes),
    rev,
    props,
    ...(restore ? { restore } : {}),
    ...(propsRefused ? { propsRefused } : {}),
    exact,
    result,
    edits,
    steps,
    ids: chosen.map((b) => b.id),
    // Nothing before it, or an empty note: undoing it all would only empty the note.
    first: e.before === null || chosen.some((b) => b.before === ""),
    gone,
  };
}

/**
 * Why a put-back may not be written under the Private rule: it would bring back words written
 * while the note was private into a note that is not private now, where they could leave Pompom.
 * Undefined when it may.
 */
function privateBack(_ctx: Context, _path: string, w: Worked): string | undefined {
  return w.propsRefused;
}

export const historyReverse = defineCommand({
  name: "history reverse",
  summary: "Put back what a change deleted, each part in its place, as one change; or undo it all",
  input: z.object({
    note: z.string().min(1).describe("A note's path, title or alias"),
    entry: z
      .string()
      .min(1)
      .describe(
        "\"now\" for Editing now, a checkpoint's id, or a recent save's number for its burst",
      ),
    parts: z
      .enum(["deleted", "all"])
      .default("deleted")
      .describe('"deleted" puts back what it deleted; "all" also takes out what it added'),
    bursts: z
      .string()
      .regex(/^\d+(,\d+)*$/)
      .optional()
      .describe("Only these bursts, by their ids from history bursts, such as 41,57"),
    preview: z
      .boolean()
      .default(false)
      .describe("Only show the put-back, as edits on the note now"),
    base: HASH.optional().describe(
      "The note's hash the put-back was shown on: nothing is written if it changed since",
    ),
    also: z
      .string()
      .regex(/^\d+(,\d+)*$/)
      .optional()
      .describe(
        "Parts, by number from the preview, to put back though the note has them elsewhere",
      ),
    skipGone: z
      .boolean()
      .default(false)
      .describe(
        "With preview only: bursts gone since they were read (writing went on) are left out, and a note or change gone since gives nothing to offer; the answer says stale, rather than an error",
      ),
  }),
  output: z.object({
    path: z.string(),
    /** The hash of the note the put-back was worked out on. */
    base: z.string(),
    /** Every part placed exactly, with nothing to choose: one click. */
    exact: z.boolean(),
    /** The note was not that version any more: this is the put-back on the note as it is now. */
    changed: z.boolean(),
    written: z.boolean(),
    /** What it does, in words: "Put back 3 paragraphs and a list". */
    words: z.string(),
    /** The same for the change's reason, the properties counted and never named. */
    reason: z.string(),
    /**
     * What the burst offers: Put back when any part comes back or awaits your choice; otherwise
     * Restore the version before this, or nothing (refused, or the note's start).
     */
    offer: z.enum(["putBack", "restore", "none"]),
    /** Some bursts asked for were gone (`skipGone`): read them again before showing this. */
    stale: z.boolean().optional(),
    /** Why there is no Put back, in one line. */
    why: z.string().optional(),
    /** The version Restore the version before this puts back: a recent save, or a save point. */
    restore: z.union([z.object({ id: z.number() }), z.object({ commit: z.string() })]).optional(),
    /** It also touched the properties, which putting back deletions leaves as they are. */
    properties: z.boolean(),
    /** Too much changed to put back parts. */
    rough: z.boolean(),
    /** Why it cannot be written, such as private words into a note that is no longer private. */
    refused: z.string().optional(),
    /** The put-back as edits on the note at `base`, offsets in UTF-16 code units. */
    edits: z.array(z.object({ from: z.number(), to: z.number(), insert: z.string() })),
    parts: z.array(partOut),
    hash: z.string().optional(),
    /** The change that made it, for change undo. */
    change: z.number().optional(),
    /** Its checkpoint, whose own entry undoes it, with the server running. */
    checkpoint: z.string().optional(),
  }),
  positional: ["note", "entry"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, input) {
    const work = async () => {
      const path = fileFor(ctx, input.note);
      const bursts = numbers(input.bursts);
      const also = numbers(input.also);
      const ask = {
        entry: input.entry,
        parts: input.parts,
        ...(bursts ? { bursts } : {}),
        ...(also ? { also } : {}),
        // Never for a write: what is written is always what was asked for, every burst of it.
        ...(input.preview && input.skipGone ? { skipGone: true } : {}),
      };
      const first = await workOut(ctx, path, ask);
      if (first.first && input.parts === "all")
        throw new CommandError(
          "refused",
          "That is the note's first version. Move the note to the trash instead.",
        );
      const shown = (r: Worked, written: boolean, changed: boolean) => {
        const refused = privateBack(ctx, path, r);
        const back = r.props.parts.filter((p) => p.included);
        const said = [r.rev.words, ...back.map((p) => partWords(p))].filter(Boolean);
        return {
          path,
          base: r.hash,
          exact: r.exact && !refused,
          ...(refused ? { refused } : {}),
          changed,
          written,
          ...(r.gone ? { stale: true } : {}),
          words:
            input.parts === "all"
              ? "Undid the change"
              : said.length
                ? `Put back ${joinWords(said)}`
                : "Nothing to put back",
          reason: input.parts === "all" ? "Undid the change" : reasonOf(r.rev.words, back.length),
          ...offerOf(r, refused),
          // A change to the properties that is not given back, or not covered (undoing it all).
          properties: r.props.parts.some((p) => p.outcome === "left"),
          rough: r.rev.rough,
          edits: r.edits,
          parts: [
            ...r.rev.stretches.map((x) => ({
              burst: r.ids[x.step] ?? 0,
              kind: x.kind,
              status: x.status,
              ...(x.reason ? { reason: x.reason } : {}),
              ...(x.flag ? { flag: x.flag } : {}),
              ...(x.under ? { under: x.under } : {}),
              included: x.included,
              text: x.text,
              ...(x.at !== undefined ? { at: x.at } : {}),
            })),
            ...r.props.parts.map((p) => ({
              burst: p.burst,
              kind: "deleted" as const,
              status:
                p.outcome === "back" || p.outcome === "choose"
                  ? p.place === "end"
                    ? "end"
                    : "exact"
                  : p.outcome,
              ...(p.reason ? { reason: p.reason } : {}),
              ...(p.outcome === "choose" ? { flag: "rename" } : {}),
              included: p.included,
              text: partWords(p),
              field: p.field,
            })),
          ],
        };
      };
      // What you approve is what is written: a put-back shown on another version is worked out again
      // on the note as it is, and shown, never written on its own.
      if (input.base !== undefined && input.base !== first.hash) return shown(first, false, true);
      const approved = input.base !== undefined || first.exact;
      if (input.preview || !approved || first.edits.length === 0 || privateBack(ctx, path, first))
        return shown(first, false, false);
      // The editing session so far, and any other app's edit, become checkpoints first, so the
      // put-back is one of its own, with or without the server.
      await ctx.settleHistory([path]);
      const content = first.result;
      // The change's reason never names a property's value: it can become a save point's message.
      const words = shown(first, true, false).reason;
      let change: number;
      try {
        change = ctx.writer().change({
          kind: "history reverse",
          mayOpen: "put back",
          author: AUTHOR,
          reason: words,
          ops: [{ op: "write", path, content, expected: first.hash }],
        }).id;
      } catch (error) {
        if (!(error instanceof WriteConflict)) throw error;
        return shown(await workOut(ctx, path, ask), false, true);
      }
      let checkpoint: string | undefined;
      if (ctx.options.history) {
        await ctx.options.history.flushChanges();
        // Named only when it is surely this change's: the newest checkpoint, holding exactly what this
        // wrote over exactly what it was worked out on. Otherwise Undo is not offered for it.
        // The change's own checkpoint is made from its journal record, so another app's later edit
        // may follow it: it is looked for among the newest few.
        const log = await ctx.options.history.log(path, 4);
        const after = Buffer.from(content, "utf8");
        const before = Buffer.from(first.now, "utf8");
        for (let k = 0; k < log.length && !checkpoint; k++) {
          const made = log[k] as { commit: string };
          const prev = log[k + 1];
          const a = await ctx.options.history.show(made.commit, path);
          const b = prev ? await ctx.options.history.show(prev.commit, path) : null;
          if (a?.equals(after) && b?.equals(before)) checkpoint = made.commit;
        }
      }
      return {
        ...shown(first, true, false),
        hash: sha256(Buffer.from(content, "utf8")),
        change,
        ...(checkpoint ? { checkpoint } : {}),
      };
    };
    if (!(input.preview && input.skipGone)) return work();
    // Asked while you write or move notes: a note renamed, or a change checkpointed, since it was
    // read is nothing to offer, not an error (an error answer is one in the page's console).
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof CommandError) || error.code !== "not_found") throw error;
      return {
        path: input.note,
        base: "",
        exact: false,
        changed: false,
        written: false,
        stale: true,
        words: "Nothing to put back",
        reason: "",
        offer: "none" as const,
        properties: false,
        rough: false,
        edits: [],
        parts: [],
      };
    }
  },
  format: (o) => {
    const lines: string[] = [];
    if (o.changed)
      lines.push("The note changed since; here is the put-back on the note as it is now.");
    if (o.refused) lines.push(o.refused);
    if (o.written) lines.push(`${o.words}. Undo it with: pompom change undo ${o.change}`);
    else if (o.edits.length === 0 || o.refused) lines.push(o.words);
    else if (o.exact && !o.changed) lines.push(`${o.words}: every part goes back exactly.`);
    else
      lines.push(
        `${o.words}, after a look. Run it again with --base ${o.base} to put it back as shown.`,
      );
    o.parts.forEach((p, i) => {
      const one = p.text.replace(/\s+/g, " ").trim();
      const short = one.length > 60 ? `${one.slice(0, 57)}…` : one;
      const how =
        p.status === "exact"
          ? "in its place"
          : p.status === "there"
            ? "already there"
            : p.status === "nowhere"
              ? "cannot tell where it went"
              : (p.reason ?? p.status);
      const choice =
        p.flag === "duplicate"
          ? ` The note has this text elsewhere: add --also ${i} to put it back here as well.`
          : p.flag === "similar"
            ? ` A similar paragraph is ${p.under ? `under ${p.under}` : "in the note"}: add --also ${i} to put it back as well.`
            : p.flag === "id"
              ? " Its block id is on another block now, so it comes back without it."
              : "";
      lines.push(
        `  ${i}. ${p.kind === "added" ? "Take out" : "Put back"} “${short}”: ${how}.${choice}`,
      );
    });
    if (o.properties) lines.push("Its change to the properties is left as it is.");
    if (o.rough) lines.push("Much of the note changed, so no part can be placed surely.");
    return lines.join("\n");
  },
});

export const historyCheckpoint = defineCommand({
  name: "history checkpoint",
  summary: "Mark a note's history now, so you can come back to this version",
  input: z.object({
    note: z.string().min(1).optional().describe("A note; all notes when left out"),
  }),
  output: z.object({ done: z.boolean() }),
  positional: ["note"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { note }) {
    const paths = note ? [noteOrPast(ctx, note)] : undefined;
    // With the server, its history checkpoints now; without, the command's end does it.
    // The server's history makes it in the background: the answer never waits on a checkpoint.
    if (ctx.options.history) void ctx.options.history.flushDue(paths ? { paths } : {});
    else ctx.writer();
    return { done: true };
  },
  format: () => "Checkpointed.",
});

/** A start time from words a person types: a date, today, yesterday, or a number of days. */
function sinceTime(text: string, now: number): number {
  const t = text.trim().toLowerCase();
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (t === "today") return midnight(new Date(now));
  if (t === "yesterday") return midnight(new Date(now - 24 * 3600 * 1000));
  const days = /^(\d+)\s*(d|day|days)$/.exec(t);
  if (days) return now - Number(days[1]) * 24 * 3600 * 1000;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (date) return new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3])).getTime();
  throw new CommandError(
    "usage",
    'Say when as a date (2026-10-02), "today", "yesterday" or a number of days ("7 days").',
  );
}

export const changesSince = defineCommand({
  name: "changes",
  summary: "What changed across the vault since a time, and who changed it",
  input: z.object({
    since: z.string().default("7 days").describe('A date, "today", "yesterday" or "7 days"'),
    limit: z.number().int().positive().max(2000).default(200),
  }),
  output: z.object({
    since: z.number(),
    changes: z.array(checkpoint.extend({ files: z.array(z.string()) })),
  }),
  positional: [],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { since, limit }) {
    const at = sinceTime(since, ctx.now);
    return { since: at, changes: await ctx.history().since(at, limit) };
  },
  format: (o) =>
    o.changes.length
      ? o.changes
          .map(
            (c) =>
              `${when(c.at)}  ${c.author}  ${c.message}${c.files.length > 1 ? ` (${c.files.length} files)` : ""}`,
          )
          .join("\n")
      : "No changes since then.",
});

/**
 * Who made a note, when an agent did (30 November 2026): the last change that created it from
 * an agent's note add, while the file is still exactly as the agent left it. Once anyone has
 * written in it, moved it or put it back, nothing: the note is then the user's, and its history
 * still says who made it. Read on Pompom's own screen, for the "Written by Claude · Undo" line.
 */
export const noteMadeBy = defineCommand({
  name: "note made-by",
  summary: "Which agent made this note, while it is as the agent left it, and its change to undo",
  input: z.object({
    path: z.string().min(1).describe("The note's path in the vault"),
  }),
  output: z.object({
    by: z.string().nullable(),
    change: z.number().nullable(),
  }),
  positional: ["path"],
  effects: READ,
  clients: ["browser"],
  needsVault: true,
  run(ctx, { path }) {
    const none = { by: null, change: null };
    const w = ctx.writer();
    const row = w.records.db
      .prepare(
        "select c.id as id, c.author as author, o.after_hash as after from change_ops o join changes c on c.id = o.change_id where o.path = ? and o.op = 'create' and c.kind = 'app note' and c.state = 'done' order by c.id desc limit 1",
      )
      .get(path) as { id: number; author: string; after: string | null } | undefined;
    if (!row?.after) return none;
    let now: string | null;
    try {
      now = w.hashOf(path);
    } catch {
      return none;
    }
    return now === row.after ? { by: row.author, change: row.id } : none;
  },
  format: (o) =>
    o.by ? `Written by ${o.by} (change ${o.change}).` : "Not an agent's note as it stands.",
});

const savePoint = z.object({
  id: z.string(),
  name: z.string(),
  commit: z.string(),
  at: z.number(),
});

export const savepointCreate = defineCommand({
  name: "savepoint create",
  noNoteData: true,
  summary: "Save the whole vault's state under a name, to come back to",
  input: z.object({
    name: z.string().min(1).max(200).describe("Such as: before reorganising Projects"),
  }),
  output: savePoint,
  positional: ["name"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { name }) {
    if (savepointName(name, false) === "")
      throw new CommandError("usage", "A save point needs a name.");
    const made = await (await ctx.historyReady()).savepoint(name, AUTHOR);
    if (!made)
      throw new CommandError("failed", "The save point could not be made; history has stopped.");
    return made;
  },
  format: (o) => `Save point "${o.name}" made (${o.id}).`,
});

export const savepointList = defineCommand({
  name: "savepoint list",
  noNoteData: true,
  summary: "The vault's save points, newest first",
  input: z.object({}),
  output: z.object({ savepoints: z.array(savePoint) }),
  positional: [],
  effects: READ,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx) {
    return { savepoints: await ctx.history().savepoints() };
  },
  format: (o) =>
    o.savepoints.length
      ? o.savepoints.map((p) => `${p.id}  ${when(p.at)}  ${p.name}`).join("\n")
      : "No save points yet.",
});

/**
 * What putting the vault back to a commit takes: each file's content then, compared with the file
 * as it is now. Files history does not keep are left as they are. A file whose name now differs
 * only in case or Unicode form is renamed back, if its content is the same.
 */
async function planRestore(ctx: Context, commit: string) {
  const history = ctx.history();
  const w = ctx.writer();
  const diff = await history.differenceFrom(commit);
  const blobs = await history.blobs(diff.flatMap((d) => (d.was ? [d.was.id] : [])));
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const untouched: string[] = [];
  const ops: ChangeOp[] = [];
  const now = new Map(diff.map((d) => [d.path, history.current(d.path)]));
  const back = new Map<string, Buffer>();
  for (const d of diff) {
    const c = now.get(d.path);
    if (!c || c.kind === "unsure")
      throw new CommandError("conflict", `${d.path} could not be read just now. Try again.`);
    if (c.kind === "untouched") {
      untouched.push(d.path);
      continue;
    }
    if (d.was) {
      const bytes = blobs.get(d.was.id);
      if (!bytes) throw new CommandError("failed", `${d.path} could not be read from history.`);
      back.set(d.path, bytes);
    }
  }
  // A name that differs only in case or Unicode form: one file, renamed back.
  const renamed = new Set<string>();
  for (const [path] of back) {
    if (now.get(path)?.kind !== "gone") continue;
    const other = diff.find(
      (d) =>
        d.was === null &&
        d.path !== path &&
        pathKey(d.path) === pathKey(path) &&
        now.get(d.path)?.kind === "file",
    );
    if (!other) continue;
    const cur = now.get(other.path) as { kind: "file"; bytes: Buffer };
    if (!cur.bytes.equals(back.get(path) as Buffer))
      throw new CommandError(
        "refused",
        `${other.path} was ${path} at the save point and has changed since. Rename it back first, then restore.`,
      );
    ops.push({ op: "move", from: other.path, to: path, expected: sha256(cur.bytes) });
    renamed.add(path).add(other.path);
    changed.push(path);
  }
  for (const d of diff) {
    if (renamed.has(d.path) || untouched.includes(d.path)) continue;
    const cur = now.get(d.path) as { kind: "file"; bytes: Buffer } | { kind: "gone" };
    const then = back.get(d.path);
    try {
      if (!then) {
        if (cur.kind === "file") {
          ops.push({ op: "delete", path: d.path, expected: sha256(cur.bytes) });
          removed.push(d.path);
        }
      } else if (cur.kind === "gone") {
        w.hashOf(d.path); // the writer's own path rules, before anything is planned on them
        ops.push({ op: "create", path: d.path, content: then });
        added.push(d.path);
      } else if (!cur.bytes.equals(then)) {
        ops.push({ op: "write", path: d.path, content: then, expected: sha256(cur.bytes) });
        changed.push(d.path);
      }
    } catch (error) {
      if (error instanceof CommandError) throw error;
      throw new CommandError(
        "refused",
        `${d.path} cannot be put back as it was: ${(error as Error).message}. Nothing was changed.`,
      );
    }
  }
  return { changed, added, removed, untouched, ops };
}

export const savepointRestore = defineCommand({
  name: "savepoint restore",
  summary: "Put the whole vault back to a save point, as one change that can be undone",
  input: z.object({
    savepoint: z.string().min(1).describe("A save point's id or name, from savepoint list"),
    preview: z.boolean().default(false).describe("Only show what would change"),
  }),
  output: z.object({
    savepoint: savePoint,
    changed: z.array(z.string()),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    /** Files history does not keep, such as those over 20 MB: left as they are. */
    untouched: z.array(z.string()),
    /** The change that did it, for change undo; absent in a preview. */
    change: z.number().optional(),
    /** The save point made just before, of the vault as it was. */
    before: savePoint.optional(),
  }),
  positional: ["savepoint"],
  effects: WRITE,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  async run(ctx, { savepoint, preview }) {
    const history = await ctx.historyReady();
    const all = await history.savepoints();
    const sp = all.find((p) => p.id === savepoint) ?? all.find((p) => p.name === savepoint);
    if (!sp) throw new CommandError("not_found", `No save point "${savepoint}".`);
    // Before anything changes, the vault as it is now becomes a save point of its own, which also
    // brings history up to date with every file. Without it, nothing is restored.
    let before: z.infer<typeof savePoint> | undefined;
    if (!preview) {
      before = (await history.savepoint(`Before restoring "${sp.name}"`, "pompom")) ?? undefined;
      if (!before)
        throw new CommandError(
          "failed",
          "The vault could not be marked before restoring, so nothing was changed.",
        );
    }
    const plan = await planRestore(ctx, sp.commit);
    const { changed, added, removed, untouched, ops } = plan;
    if (preview || ops.length === 0)
      return { savepoint: sp, changed, added, removed, untouched, ...(before ? { before } : {}) };
    // The journal checks every file against the hash it had when this was planned: if anything
    // changed since, nothing is written.
    const r = ctx.writer().change({
      kind: "savepoint restore",
      mayOpen: "put back",
      author: AUTHOR,
      reason: `Restored the save point "${sp.name}"`,
      ops,
    });
    if (ctx.options.history) await ctx.options.history.flushChanges();
    return { savepoint: sp, changed, added, removed, untouched, change: r.id, before };
  },
  format: (o) => {
    const count = (n: number, what: string) => (n ? `${n} ${what}` : "");
    const what =
      [
        count(o.changed.length, "changed"),
        count(o.added.length, "brought back"),
        count(o.removed.length, "removed"),
      ]
        .filter(Boolean)
        .join(", ") || "nothing to change";
    const head =
      o.change === undefined
        ? `Restoring "${o.savepoint.name}" would change: ${what}.`
        : `Restored "${o.savepoint.name}": ${what}. Undo it with: pompom change undo ${o.change}`;
    return [
      head,
      ...o.changed.map((p) => `  changed  ${p}`),
      ...o.added.map((p) => `  back     ${p}`),
      ...o.removed.map((p) => `  removed  ${p}`),
      ...(o.untouched.length
        ? [`Not in history, so left as they are: ${o.untouched.join(", ")}`]
        : []),
    ].join("\n");
  },
});

/** Every file in the vault, the trash included, whose name or bytes hold one of `finds`. */
function filesHolding(root: string, finds: Buffer[]): string[] {
  const found: string[] = [];
  const has = (b: Buffer) => finds.some((f) => b.indexOf(f) >= 0);
  const walk = (dir: string, prefix: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git" || (e.name.startsWith(".") && e.name !== ".trash")) continue;
      const path = `${prefix}${e.name}`;
      const kind = entryKind(dir, e);
      if (has(Buffer.from(e.name, "utf8"))) found.push(path);
      else if (kind === "folder") walk(join(dir, e.name), `${path}/`);
      else if (kind === "file") {
        try {
          if (has(readFileSync(join(dir, e.name)))) found.push(path);
        } catch {
          // Unreadable: not something Pompom can clean either.
        }
      }
    }
  };
  walk(root, "");
  return found;
}

/** What forgetting cannot reach, said plainly. */
const BEYOND = [
  "copies already in the backup mirror, and the versions and trash it keeps",
  "the disk itself, until the space is written over",
  "the text Pompom read from a PDF that held it, kept in Pompom's cache until no PDF has held it for 30 days",
  "the text Pompom read from a picture that held it, kept in Pompom's cache",
  "the names of notes in Pompom's check for private text, which holds no words",
  "captures still in the capture queue",
  "the names of sites Pompom fetched, in the Call log and as the sites' icons for links, until you clear them or about three months pass",
  "Pompom's service log, which can name notes",
  "what a browser keeps of its own: words typed and not yet saved, and recent searches",
];

/** Said after a forget, since Related's reading of the vault went with the words. */
const REREADS =
  "Related notes reads your notes again when you next start Pompom, in the background: for 5,000 notes, minutes on an Apple-silicon Mac, up to an hour on Windows or an Intel Mac.";

/** Said after a forget, since search by meaning's reading went with the words. */
const MEANING_REREADS =
  "Search by meaning reads your notes again when you next start Pompom, in the background.";

/** The running server's hold on the vault, in words that say what to do. */
const SERVER_RUNNING =
  "Pompom is running, so nothing can be forgotten yet. Stop it (pompom stop if it runs in the background, Ctrl-C if it runs in a terminal). Run this again, then start Pompom again.";

/** A copy of the records taken before an update, and its SQLite side files (records.ts). */
const RECORD_COPY = /^records-\d+-[0-9A-Za-z.-]+\.db(?:-wal|-shm|-journal)?$/;

/**
 * Everything Pompom rebuilds that may hold the words, first, so that one in use stops the command
 * before any record has been cleared: only rebuilt copies are gone then, and running it again
 * finishes the job. Reading Related's or the Graph's files for the words would miss them (a preview
 * is cut short, a topic name is a choice of words, a deleted row stays in the file's free pages).
 */
function removeRebuiltCopies(ctx: Context): { relatedHadRead: boolean; meaningHadRead: boolean } {
  // The copies taken before an update are deleted by name inside `updates/`: never through a link
  // or junction put there in its place, which could lead into the vault (Codex, cache check round
  // 1). Refused before anything is removed, so nothing is half done.
  const updates = join(ctx.cacheDir(), "updates");
  let updatesThere = false;
  try {
    const found = lstatSync(updates);
    if (!found.isDirectory())
      throw new CommandError(
        "refused",
        `Nothing has been forgotten: ${updates} is not a plain folder (a link, or a file), and Pompom will not delete through it. Remove it, then run this again.`,
      );
    updatesThere = true;
  } catch (error) {
    if (error instanceof CommandError) throw error;
  }
  closeTrashIndexAt(ctx.cacheDir());
  ctx.releaseIndex();
  const cache = ctx.cacheDir();
  const relatedHadRead = existsSync(join(cache, "vectors.db"));
  // Search by meaning's pieces keep their words (12 November 2026: forget had left them). It reads
  // again only with its piece on and its model here (after Remove, the store is left but nothing
  // reads).
  const meaningHadRead =
    existsSync(join(cache, "meaning.db")) &&
    (ctx.options.features ?? featuresAtStart())["search-meaning"] === true &&
    modelStateOf(BGE_M3, modelDirOf(BGE_M3, machineDir())).state === "here";
  try {
    for (const db of [
      "index.db",
      "graph-past.sqlite",
      "graph-history.sqlite",
      "trash.sqlite",
      "vectors.db",
      "meaning.db",
      "graph.sqlite",
    ])
      for (const f of [db, `${db}-wal`, `${db}-shm`]) rmSync(join(cache, f), { force: true });
    // Copies of pictures (previews, iPhone pictures as JPEG): made again from what is left.
    rmSync(join(cache, "pictures"), { recursive: true, force: true });
    // Whole copies of the records taken before an update, and what a stopped backup or restore left.
    // Only the copies' own names (records.ts, copyRecordsChecked), whole: never a note's.
    if (updatesThere)
      for (const n of readdirSync(updates))
        if (RECORD_COPY.test(n)) rmSync(join(updates, n), { force: true });
    for (const d of ["backup-work", "restore-work"])
      rmSync(join(cache, d), { recursive: true, force: true });
  } catch {
    throw new CommandError(
      "failed",
      "A copy Pompom keeps of your notes is in use, so nothing has been forgotten yet. Try again in a moment.",
    );
  }
  return { relatedHadRead, meaningHadRead };
}

export const forget = defineCommand({
  name: "forget",
  summary: "Remove a deleted note, or text pasted by mistake, from the whole of history",
  input: z
    .object({
      path: z.string().min(1).optional().describe("A note's path, once it is in the trash or gone"),
      text: z
        .string()
        .min(6)
        .optional()
        .describe(
          'The text to remove; "-" reads it from input, so it never shows in a command line',
        ),
      preview: z.boolean().default(false).describe("Only show what would be removed"),
    })
    .refine((v) => (v.path === undefined) !== (v.text === undefined), {
      message: "Give a path or a text, not both",
    }),
  output: z.object({
    preview: z.boolean(),
    checkpoints: z.number(),
    /** How many recent saves went. Absent in a preview, which does not count them. */
    recentSaves: z.number().optional(),
    /** Earlier backup copies, and records set aside by a restore, removed because they may hold it. */
    backups: z.number().optional(),
    trash: z.number(),
    /** Still found in history afterwards: 0 when it is gone. */
    left: z.number(),
    cannotReach: z.array(z.string()),
    /** Related had read the vault, and that reading went with the words: it reads again. */
    relatedReadsAgain: z.boolean().optional(),
    meaningReadsAgain: z.boolean().optional(),
  }),
  positional: [],
  effects: { vault: "write", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  async run(ctx, { path, text, preview }) {
    const history = await ctx.historyReady().catch((e: unknown) => {
      if (e instanceof VaultHeldError && e.purpose === SERVER_PURPOSE)
        throw new CommandError("refused", SERVER_RUNNING);
      throw e;
    });
    const w = ctx.writer();
    const root = ctx.vault().root;
    const busy = w.records.unfinishedChanges();
    if (busy.length)
      throw new CommandError(
        "refused",
        `A change is not finished (${busy.map((c) => c.id).join(", ")}). See pompom change list first.`,
      );
    const target = path !== undefined ? { path } : { text: text as string };
    const finds = needles(target).map((n) => Buffer.from(n, "latin1"));
    if (path !== undefined) {
      ctx.vault().resolve(path);
      if (w.hashOf(path) !== null)
        throw new CommandError(
          "refused",
          `${path} is still in the vault. Move it to the trash first.`,
        );
    } else {
      const still = filesHolding(root, finds);
      const inTrash = still.filter((p) => p.startsWith(`${TRASH}/`));
      const inNotes = still.filter((p) => !p.startsWith(`${TRASH}/`));
      if (inNotes.length)
        throw new CommandError(
          "refused",
          `The text is still in ${inNotes.slice(0, 5).join(", ")}${inNotes.length > 5 ? " and more" : ""}. Take it out first.`,
        );
      if (inTrash.length)
        throw new CommandError(
          "refused",
          "The text is in something in the trash. Empty it from the trash first (pompom trash purge).",
        );
    }
    // A forgotten note's deletions in the trash go too.
    // A file trashed on its own, or inside a folder that was trashed whole.
    const deletions =
      path !== undefined
        ? listTrash(w).filter((d) => entriesOf(d).some((e) => e.path === path))
        : [];
    const trashPaths = deletions.flatMap((d) => [
      `${TRASH}/${d.id}/files/${path}`,
      `${TRASH}/${d.id}/manifest.yaml`,
    ]);
    const matches = finds.length
      ? (bytes: Buffer) => finds.some((f) => bytes.indexOf(f) >= 0)
      : undefined;
    const words =
      path !== undefined
        ? [path]
        : [...new Set(needles(target).map((n) => Buffer.from(n, "latin1").toString("utf8")))];
    if (preview) {
      const p = await history.forgetPreview(target);
      return {
        preview: true,
        checkpoints: p.commits,
        trash: deletions.length,
        left: p.objects,
        cannotReach: BEYOND,
      };
    }
    // Every check, and history rebuilt as new objects, before anything is deleted: a refusal from
    // git leaves Pompom's own copies as they were.
    // Related's lock, then search by meaning's (always in that order), while their files go, so a
    // reading pass in another terminal is not writing to them.
    const held: (() => void)[] = [];
    const letReadersGo = () => {
      for (const release of held.reverse()) release();
    };
    try {
      for (const lock of ["vectors-lock.db", "meaning-lock.db"])
        held.push(takeLock(join(ctx.cacheDir(), lock)));
    } catch (e) {
      letReadersGo();
      if (e instanceof LockHeld)
        throw new CommandError(
          "refused",
          "Pompom is reading your notes in another terminal, so nothing can be forgotten yet. Try again when that has finished.",
        );
      throw e;
    }
    let prepared: Awaited<ReturnType<typeof history.prepareForget>>;
    let relatedHadRead: boolean;
    let meaningHadRead: boolean;
    try {
      prepared = await history.prepareForget(target);
      ({ relatedHadRead, meaningHadRead } = removeRebuiltCopies(ctx));
    } finally {
      letReadersGo();
    }
    if (deletions.length) {
      const ops = deletions.flatMap((d) => forgetEntryOps(w, d, path as string));
      if (ops.length)
        w.change({
          kind: "forget",
          author: AUTHOR,
          reason: "Emptied a deletion from the trash",
          ops,
        });
      for (const d of deletions) removeEmptyFolders(w, d.id);
    }
    // Pompom's own records next: recent undo and the journal. If history cannot be rewritten after
    // this, running forget again finishes it.
    // At hand's record of opens: no open of a forgotten note is kept for its 30 days.
    if (path !== undefined) {
      const opens = OpenRecord.ifExists(ctx.cacheDir(), ctx.vault().root);
      try {
        opens?.removed([path, ...trashPaths]);
      } finally {
        opens?.close();
      }
    }
    const cleared = w.records.forget({
      paths: path !== undefined ? [path, ...trashPaths] : [],
      words,
      ...(path !== undefined
        ? { unlisted: (m: string, bytes: Buffer) => manifestForgetting(m, bytes, path) }
        : {}),
      ...(matches ? { matches } : {}),
    });
    const r = await history.forget(prepared);
    // Pompom's own backups, which may hold it too: a fresh copy, then the earlier ones go.
    let backups = 0;
    const unreachedBackups: string[] = [];
    const id = readSettings(ctx.vault()).settings.id;
    if (id) {
      const b = await forgetInBackups({
        root: ctx.vault().root,
        vaultId: id,
        cacheDir: ctx.cacheDir(),
        records: w.records,
        history,
        keychain: ctx.keychain(),
        now: () => ctx.now,
      });
      backups = b.removed;
      if (b.kept)
        unreachedBackups.push(
          `${b.kept} backup cop${b.kept === 1 ? "y" : "ies"} beside the vault, kept because ${b.reason}`,
        );
    }
    return {
      preview: false,
      ...(relatedHadRead ? { relatedReadsAgain: true } : {}),
      ...(meaningHadRead ? { meaningReadsAgain: true } : {}),
      backups,
      checkpoints: r.commits,
      recentSaves: cleared.versions,
      trash: deletions.length,
      left: r.left + cleared.left,
      cannotReach: [
        ...r.unreached.map((ref) => `${ref}, which is not a branch or tag`),
        ...unreachedBackups,
        ...BEYOND,
      ],
    };
  },
  format: (o) =>
    [
      o.preview
        ? `Forgetting would rewrite ${o.checkpoints} checkpoint${o.checkpoints === 1 ? "" : "s"}${o.trash ? ` and remove ${o.trash} deletion${o.trash === 1 ? "" : "s"} from the trash` : ""}. Recent saves that hold it would be removed too; this preview does not count them.`
        : o.left === 0
          ? `Forgotten: ${o.checkpoints} checkpoint${o.checkpoints === 1 ? "" : "s"} rewritten, ${o.recentSaves} recent save${o.recentSaves === 1 ? "" : "s"} removed${o.backups ? `, ${o.backups} earlier cop${o.backups === 1 ? "y" : "ies"} of Pompom's records removed` : ""}. History no longer holds it.`
          : `Rewritten, but ${o.left} object${o.left === 1 ? "" : "s"} still hold it.`,
      "Pompom cannot reach:",
      ...o.cannotReach.map((c) => `  ${c}`),
      ...(o.relatedReadsAgain ? [REREADS] : []),
      ...(o.meaningReadsAgain ? [MEANING_REREADS] : []),
    ].join("\n"),
});

export const HISTORY_COMMANDS = [
  historyList,
  historyShow,
  historyDiff,
  historyRestore,
  historyRevert,
  historyBursts,
  historyReverse,
  historyCheckpoint,
  changesSince,
  noteMadeBy,
  savepointCreate,
  savepointList,
  savepointRestore,
  forget,
];
